import * as echarts from 'echarts';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * ECharts wrapper.
 *
 * ECharts needs concrete colours, but the palette lives in CSS custom properties so light and dark
 * swap in one place. This resolves the tokens from computed style at render time and re-resolves
 * when the mode changes — dark is a *selected* set of steps validated against the dark surface,
 * not an automatic flip, so it has to be read rather than derived.
 */

export interface Tokens {
  readonly surface: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly gridline: string;
  readonly axis: string;
  readonly series: Readonly<Record<string, string>>;
  /**
   * Fixed-order slots for charts whose categories are not the four surfaces — people, models.
   * Assigned in order and never cycled; anything past the last slot takes `seriesOther`.
   */
  readonly categorical: readonly string[];
  /**
   * Slots for a line chart's named series: three, then "Other" in `seriesOther`.
   *
   * Lines cross, so every pair can end up side by side, and the palette has to hold up across all
   * pairs rather than only neighbours. Run through the palette validator with `--pairs all`, no
   * four of the six categorical colours pass in dark mode (pink and green fall to ΔE 5.1 under
   * deuteranopia), and in light mode five fail outright (blue and purple ΔE 13.6 with full colour
   * vision). Blue, orange and green pass in both. A fourth line goes into "Other", or the chart
   * gets split, rather than taking a colour nobody can tell apart.
   */
  readonly lines: readonly string[];
  readonly seriesOther: string;
  readonly status: Readonly<Record<'good' | 'warning' | 'critical', string>>;
  /** For a status written as text on the chart, where the status colour itself is under 4.5:1. */
  readonly textCritical: string;
}

function readTokens(): Tokens {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string): string => style.getPropertyValue(name).trim();

  return {
    surface: v('--surface'),
    textPrimary: v('--text-primary'),
    textSecondary: v('--text-secondary'),
    textMuted: v('--text-muted'),
    gridline: v('--gridline'),
    axis: v('--axis'),
    series: {
      GitHubCopilot: v('--series-github'),
      M365Copilot: v('--series-m365'),
      CopilotStudio: v('--series-studio'),
      Foundry: v('--series-foundry'),
      Cowork: v('--series-5'),
    },
    categorical: [
      v('--series-github'),
      v('--series-m365'),
      v('--series-studio'),
      v('--series-foundry'),
      v('--series-5'),
      v('--series-6'),
    ],
    lines: [v('--series-github'), v('--series-m365'), v('--series-studio')],
    seriesOther: v('--series-other'),
    status: {
      good: v('--status-good'),
      warning: v('--status-warning'),
      critical: v('--status-critical'),
    },
    textCritical: v('--text-critical'),
  };
}

/** Resolved palette tokens, refreshed when the colour scheme changes. */
export function useTokens(): Tokens {
  const [tokens, setTokens] = useState<Tokens>(() => readTokens());

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const refresh = (): void => setTokens(readTokens());
    media.addEventListener('change', refresh);

    // The viewer's own toggle stamps data-theme on the root, which no media query observes.
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => {
      media.removeEventListener('change', refresh);
      observer.disconnect();
    };
  }, []);

  return tokens;
}

/**
 * Shared chart chrome.
 *
 * Grid and axes are deliberately recessive — hairline gridlines on the y-axis only, no vertical
 * rules, no axis line under a categorical scale. The data should be the only assertive thing on
 * the surface.
 */
export interface BaseChrome {
  readonly backgroundColor: string;
  readonly animationDuration: number;
  readonly textStyle: Record<string, unknown>;
  readonly grid: Record<string, unknown>;
  readonly legend: Record<string, unknown>;
  readonly tooltip: Record<string, unknown>;
}

export function baseOption(tokens: Tokens): BaseChrome {
  return {
    backgroundColor: 'transparent',
    animationDuration: 260,
    textStyle: {
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      color: tokens.textSecondary,
    },
    // Bottom padding reserves the legend's row. Without it the legend lands on top of the axis
    // labels — which is invisible until the chart is actually rendered and looked at.
    grid: { left: 8, right: 12, top: 28, bottom: 30, containLabel: true },
    legend: {
      type: 'scroll',
      bottom: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 14,
      // Legend text wears an ink token, never the series colour — the swatch carries identity.
      textStyle: { color: tokens.textSecondary, fontSize: 12 },
    },
    tooltip: {
      backgroundColor: tokens.surface,
      borderColor: tokens.axis,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: tokens.textPrimary, fontSize: 12 },
      extraCssText: 'box-shadow: 0 4px 14px rgba(0,0,0,0.10); border-radius: 8px;',
    },
  };
}

/**
 * Axis and option helpers return plain objects rather than ECharts' component types.
 *
 * ECharts models an axis as a union of five variants discriminated by a `mainType` field it fills
 * in itself, so a spread of a shared axis helper never satisfies both the x and y positions. The
 * cast is confined to `option()` below: one place, where what is given up is stated, rather than
 * an `as` at every call site pretending to be a type check.
 */
export function categoryAxis(tokens: Tokens): Record<string, unknown> {
  return {
    type: 'category',
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: tokens.textMuted, fontSize: 11, hideOverlap: true },
  };
}

export function valueAxis(
  tokens: Tokens,
  formatter?: (value: number) => string,
): Record<string, unknown> {
  return {
    type: 'value',
    splitLine: { lineStyle: { color: tokens.gridline, width: 1 } },
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      color: tokens.textMuted,
      fontSize: 11,
      ...(formatter ? { formatter } : {}),
    },
  };
}

/**
 * Assert a built option.
 *
 * ECharts validates the option at runtime and ignores what it does not recognise, so the
 * structural check TypeScript can offer here is weak anyway — it rejects valid configurations far
 * more often than it catches mistakes. Charts are verified by rendering them, which is step 7 of
 * the procedure and the only check that catches a collision or an overflow.
 */
export function option(built: Record<string, unknown>): echarts.EChartsOption {
  return built as echarts.EChartsOption;
}

export interface ChartProps {
  readonly option: echarts.EChartsOption;
  readonly height?: number;
  /** Announced to assistive technology in place of the canvas. */
  readonly ariaLabel: string;
}

export function Chart({ option, height = 260, ariaLabel }: ChartProps): React.ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!container.current) return;
    instance.current = echarts.init(container.current, undefined, { renderer: 'canvas' });

    const observer = new ResizeObserver(() => instance.current?.resize());
    observer.observe(container.current);

    return () => {
      observer.disconnect();
      instance.current?.dispose();
      instance.current = null;
    };
  }, []);

  useEffect(() => {
    // `true` replaces rather than merges: a series list that shrank must not leave the old series
    // painted underneath, which is how a removed filter appears to still be applied.
    instance.current?.setOption(option, true);
  }, [option]);

  return (
    <div ref={container} style={{ height, width: '100%' }} role="img" aria-label={ariaLabel} />
  );
}

/**
 * Memoize an option so `setOption` is not called on every parent render.
 *
 * The dependency array is passed through rather than inferred: chart inputs are usually derived
 * arrays that are structurally equal but referentially new on every render, so callers key on a
 * serialized form instead. That is deliberate, which is why the exhaustive-deps rule is not
 * configured for this package.
 */
export function useOption(
  build: () => echarts.EChartsOption,
  deps: readonly unknown[],
): echarts.EChartsOption {
  return useMemo(build, deps);
}
