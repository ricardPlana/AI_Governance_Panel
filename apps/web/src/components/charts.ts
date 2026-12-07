import type { EChartsOption } from 'echarts';

import { SURFACE_LABEL, SURFACE_ORDER } from '../format';
import { baseOption, categoryAxis, option, valueAxis, type Tokens } from './Chart';

/**
 * Chart builders.
 *
 * Mark specs live here rather than at each call site, so every chart in the panel shares them:
 * thin marks, a 2px surface gap between stacked segments, rounded data-ends away from the
 * baseline, 2px lines, 8px markers, and a hover layer on everything that plots.
 */

/** Each of two adjacent segments contributes 1px, so the seam between them reads as 2px. */
const SURFACE_GAP = 1;

const labelFormatter =
  (format: (n: number) => string) =>
  (params: { value: unknown }): string =>
    format(Number(params.value));

/**
 * Cost stacked by surface over time.
 *
 * Series order is fixed by `SURFACE_ORDER`, never by magnitude — a surface must keep its colour
 * when a filter removes another, and rank-ordered colour makes two screenshots incomparable. That
 * order also keeps orange and yellow non-adjacent in the stack, which is the pair the palette
 * validator flags as weakest.
 */
export function stackedCostBySurface(
  tokens: Tokens,
  dates: readonly string[],
  valuesBySurface: Readonly<Record<string, readonly number[]>>,
  format: (n: number) => string,
): EChartsOption {
  const base = baseOption(tokens);
  const present = SURFACE_ORDER.filter((s) => valuesBySurface[s]?.some((v) => v > 0));

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      valueFormatter: (value: unknown) => format(Number(value)),
    },
    xAxis: { ...categoryAxis(tokens), data: [...dates] },
    yAxis: valueAxis(tokens, format),
    series: present.map((surface, index) => ({
      name: SURFACE_LABEL[surface] ?? surface,
      type: 'bar',
      stack: 'cost',
      barMaxWidth: 26,
      itemStyle: {
        color: tokens.series[surface] ?? tokens.textMuted,
        borderColor: tokens.surface,
        borderWidth: SURFACE_GAP,
        // Only the topmost segment is rounded: the rounded end marks where the bar stops, and
        // rounding every segment would suggest each is a bar in its own right.
        borderRadius: index === present.length - 1 ? [4, 4, 0, 0] : 0,
      },
      data: [...(valuesBySurface[surface] ?? [])],
    })),
  });
}

/**
 * A legend for line charts: each entry draws its line's own stroke, solid or dashed.
 *
 * The base legend forces a square swatch, which shows only colour. Two lines that share a colour
 * and differ by dash (daily and weekly, actual and projection) then had identical legend entries,
 * and the one thing telling them apart was missing from the key. Without a forced icon, ECharts
 * draws a line series' legend from its own `lineStyle`, dash included.
 */
function lineLegend(base: ReturnType<typeof baseOption>): Record<string, unknown> {
  const { icon: _square, ...rest } = base.legend;
  // Long enough to show two dashes, and no symbol in the middle: the default dot broke the solid
  // line too, and then solid and dashed entries looked alike.
  return { ...rest, itemWidth: 34, itemHeight: 10, itemStyle: { opacity: 0 } };
}

/**
 * A line's data with a marker on every point that has no neighbour.
 *
 * Lines are drawn without symbols, which is right for a dense series and wrong for a point with a
 * gap on both sides: a lone day between missing ones, or the first day of a month. Such a point
 * has no segment to draw, so without its own marker it is not on the chart at all.
 */
export function markIsolated(
  values: readonly (number | null)[],
): (number | null | { value: number; symbol: string; symbolSize: number })[] {
  return values.map((v, i) => {
    if (v == null) return v;
    const before = i > 0 ? values[i - 1] : null;
    const after = i < values.length - 1 ? values[i + 1] : null;
    return before == null && after == null ? { value: v, symbol: 'circle', symbolSize: 8 } : v;
  });
}

/**
 * A time series, one line per named key.
 *
 * Callers colour named series from `tokens.lines` (three slots) and put the rest in "Other". A
 * second measure of the same thing, such as weekly next to daily, keeps its colour and is dashed.
 */
export function trendLines(
  tokens: Tokens,
  dates: readonly string[],
  series: readonly {
    name: string;
    color: string;
    values: readonly (number | null)[];
    dashed?: boolean;
  }[],
  format: (n: number) => string,
): EChartsOption {
  const base = baseOption(tokens);

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      // Crosshair rather than per-point: on a dense series, hitting an individual point is fiddly,
      // and comparing series at one date is the actual question.
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: tokens.axis, width: 1 } },
      valueFormatter: (value: unknown) => (value === null ? '—' : format(Number(value))),
    },
    // A single series needs no legend box — the card title names it. Two or more always get one,
    // so identity is never carried by colour alone.
    legend: series.length > 1 ? lineLegend(base) : { show: false },
    xAxis: { ...categoryAxis(tokens), boundaryGap: false, data: [...dates] },
    yAxis: valueAxis(tokens, format),
    series: series.map((s) => ({
      name: s.name,
      type: 'line',
      smooth: false,
      // Symbols off for the line, on for each isolated point (see markIsolated).
      showSymbol: true,
      symbol: 'none',
      symbolSize: 8,
      // A gap in the data is a gap in the line. Joining across it would invent a trend.
      connectNulls: false,
      lineStyle: { width: 2, color: s.color, ...(s.dashed ? { type: 'dashed' } : {}) },
      itemStyle: { color: s.color, borderColor: tokens.surface, borderWidth: 2 },
      emphasis: { focus: 'series' },
      data: markIsolated(s.values),
    })),
  });
}

/**
 * Ranked horizontal bars — a top-N.
 *
 * Horizontal because the labels are names: agents, deployments, logins. Rotated labels under a
 * vertical bar chart are the most common way to make a ranking unreadable.
 */
export function rankedBars(
  tokens: Tokens,
  labels: readonly string[],
  values: readonly number[],
  color: string,
  format: (n: number) => string,
): EChartsOption {
  const base = baseOption(tokens);

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: 'item',
      valueFormatter: (v: unknown) => format(Number(v)),
    },
    legend: { show: false },
    grid: { left: 16, right: 68, top: 8, bottom: 8, containLabel: true },
    xAxis: { ...valueAxis(tokens, format), splitLine: { show: false }, axisLabel: { show: false } },
    // Reversed: ECharts draws a category axis bottom-up, so the largest belongs last.
    yAxis: { ...categoryAxis(tokens), data: [...labels].reverse() },
    series: [
      {
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: { color, borderRadius: [0, 4, 4, 0] },
        // Direct labels instead of an axis to read against — and the relief the palette validator
        // requires for the sub-3:1 light-mode series colours.
        label: {
          show: true,
          position: 'right',
          color: tokens.textSecondary,
          fontSize: 11,
          formatter: labelFormatter(format),
        },
        data: [...values].reverse(),
      },
    ],
  });
}

/**
 * Budget consumption as a bar with the budget drawn as a line.
 *
 * A bar rather than a radial gauge: a gauge spends a lot of pixels encoding one number along an
 * arc that is harder to compare across four surfaces than four bars sharing an axis. The budget is
 * a mark line, so "how close am I" is spatial rather than inferred from a colour change — colour
 * is reinforcement here, and the RAG badge beside the chart carries the word.
 */
export function budgetBars(
  tokens: Tokens,
  rows: readonly { surface: string; pct: number; warnAt: number }[],
  format: (n: number) => string,
  budgetLabel: string,
): EChartsOption {
  const base = baseOption(tokens);
  const reversed = [...rows].reverse();

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: 'item',
      valueFormatter: (v: unknown) => format(Number(v)),
    },
    legend: { show: false },
    grid: { left: 8, right: 64, top: 24, bottom: 8, containLabel: true },
    // The axis always reaches 100 so the budget line is on screen. Scaling to the data max
    // instead pushes the reference off the chart exactly when spend is comfortable — and a
    // "how close am I to budget" chart with no budget on it answers nothing.
    xAxis: {
      ...valueAxis(tokens, (v: number) => `${v}%`),
      min: 0,
      max: (value: { max: number }) => Math.max(110, Math.ceil(value.max / 10) * 10 + 10),
    },
    yAxis: {
      ...categoryAxis(tokens),
      data: reversed.map((r) => SURFACE_LABEL[r.surface] ?? r.surface),
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: (params: { dataIndex: number }) => {
            const row = reversed[params.dataIndex];
            if (!row) return tokens.status.good;
            if (row.pct >= 100) return tokens.status.critical;
            if (row.pct >= row.warnAt) return tokens.status.warning;
            return tokens.status.good;
          },
        },
        label: {
          show: true,
          position: 'right',
          color: tokens.textSecondary,
          fontSize: 11,
          formatter: labelFormatter(format),
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: tokens.axis, type: 'dashed', width: 1 },
          // Was a fixed English 'budget' at 10 px on a Spanish page.
          label: { show: true, formatter: budgetLabel, color: tokens.textSecondary, fontSize: 11 },
          data: [{ xAxis: 100 }],
        },
        data: reversed.map((r) => r.pct),
      },
    ],
  });
}

/** A distribution — counts by a discrete key. */
export function categoryBars(
  tokens: Tokens,
  labels: readonly string[],
  values: readonly number[],
  color: string,
  format: (n: number) => string,
  /**
   * Rotate the category labels.
   *
   * ECharts drops colliding axis labels rather than overlapping them, which is the right default
   * and a quiet one: with long names half the categories simply stop being named and the chart
   * looks fine. Model identifiers are long enough to trigger it, so callers with wide labels ask
   * for rotation rather than losing them.
   */
  rotateLabels = false,
): EChartsOption {
  const base = baseOption(tokens);

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: 'item',
      valueFormatter: (v: unknown) => format(Number(v)),
    },
    legend: { show: false },
    grid: { left: 8, right: 12, top: 26, bottom: 4, containLabel: true },
    xAxis: {
      ...categoryAxis(tokens),
      data: [...labels],
      ...(rotateLabels
        ? { axisLabel: { rotate: 30, interval: 0, hideOverlap: false, margin: 10 } }
        : {}),
    },
    yAxis: valueAxis(tokens, format),
    series: [
      {
        type: 'bar',
        barMaxWidth: 34,
        itemStyle: { color, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: 'top',
          color: tokens.textSecondary,
          fontSize: 11,
          formatter: labelFormatter(format),
        },
        data: [...values],
      },
    ],
  });
}

/**
 * A daily series with anomalous days marked.
 *
 * The anomaly is its own series rather than a recoloured point, so it earns a legend entry and a
 * distinct shape. A red dot alone would be colour carrying meaning, which is the one thing status
 * colour may never do.
 */
export function anomalyLine(
  tokens: Tokens,
  dates: readonly string[],
  values: readonly number[],
  anomalies: readonly (number | null)[],
  color: string,
  format: (n: number) => string,
  labels: { readonly tokens: string; readonly anomaly: string } = {
    tokens: 'Tokens',
    anomaly: 'Anomaly (>3σ)',
  },
): EChartsOption {
  const base = baseOption(tokens);

  return option({
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: tokens.axis, width: 1 } },
      valueFormatter: (value: unknown) => (value === null ? '—' : format(Number(value))),
    },
    xAxis: { ...categoryAxis(tokens), boundaryGap: false, data: [...dates] },
    yAxis: valueAxis(tokens, format),
    series: [
      {
        name: labels.tokens,
        type: 'line',
        showSymbol: true,
        symbol: 'none',
        symbolSize: 8,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        data: markIsolated(values),
      },
      {
        name: labels.anomaly,
        type: 'scatter',
        symbol: 'diamond',
        symbolSize: 12,
        itemStyle: { color: tokens.status.critical, borderColor: tokens.surface, borderWidth: 2 },
        data: [...anomalies],
      },
    ],
  });
}

/**
 * Cumulative spend through a month: actual, forecast, last month and a budget line.
 *
 * This month and its forecast are one entity, so they share one colour: actual solid and heaviest,
 * the forecast dashed so it reads as the continuation. Last month is context, so it is a thin
 * neutral grey, a different hue rather than a nearby shade of the same ink. Three greys a step
 * apart were indistinguishable on screen. The budget is a critical-status rule with its own label.
 *
 * `hue` is the product colour when the chart belongs to one product (Cowork's credits). Without
 * one, as for spend across every product, the line is ink: blue would read as GitHub.
 *
 * The latest actual day carries a marker and its value. Early in a month "actual" is a single
 * point, and a line without symbols draws nothing at all for it.
 */
export function burnupLines(
  tokens: Tokens,
  days: readonly string[],
  series: {
    readonly actual: readonly (number | null)[];
    readonly forecast: readonly (number | null)[];
    readonly previous: readonly (number | null)[];
    readonly budget: number | null;
  },
  labels: {
    readonly actual: string;
    readonly forecast: string;
    readonly previous: string;
    readonly budget: string;
  },
  format: (n: number) => string,
  hue?: string,
): EChartsOption {
  const base = baseOption(tokens);
  const ink = hue ?? tokens.textPrimary;
  let lastActual = -1;
  series.actual.forEach((v, i) => {
    if (v != null) lastActual = i;
  });
  const actualData = series.actual.map((v, i) =>
    i === lastActual && v != null
      ? {
          value: v,
          symbol: 'circle',
          symbolSize: 9,
          label: {
            show: true,
            position: 'top' as const,
            color: tokens.textPrimary,
            fontSize: 11,
            fontWeight: 600 as const,
            formatter: format(v),
          },
        }
      : v,
  );
  const line = (
    name: string,
    data: readonly (number | null)[],
    style: Record<string, unknown>,
  ) => ({
    name,
    type: 'line',
    showSymbol: false,
    symbol: 'circle',
    symbolSize: 8,
    connectNulls: false,
    lineStyle: style,
    itemStyle: { color: style['color'], borderColor: tokens.surface, borderWidth: 2 },
    data: [...data],
  });

  return option({
    ...base,
    legend: lineLegend(base),
    tooltip: {
      ...base.tooltip,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: tokens.axis, width: 1 } },
      valueFormatter: (value: unknown) => (value == null ? '—' : format(Number(value))),
    },
    xAxis: { ...categoryAxis(tokens), boundaryGap: false, data: [...days] },
    yAxis: valueAxis(tokens, format),
    series: [
      line(labels.previous, series.previous, { width: 1.5, color: tokens.seriesOther }),
      line(labels.forecast, series.forecast, { width: 2, color: ink, type: 'dashed' }),
      {
        ...line(labels.actual, [], { width: 3, color: ink }),
        // Symbols off for the line, on for the one item that asks for its own (the latest day).
        showSymbol: true,
        symbol: 'none',
        data: actualData,
        ...(series.budget == null
          ? {}
          : {
              markLine: {
                symbol: 'none',
                silent: true,
                lineStyle: { color: tokens.status.critical, type: 'dashed', width: 1.5 },
                label: {
                  position: 'insideStartTop',
                  color: tokens.textCritical,
                  fontSize: 11,
                  formatter: `${labels.budget} ${format(series.budget)}`,
                },
                data: [{ yAxis: series.budget }],
              },
            }),
      },
    ],
  });
}

/** A bare trend line for a tile: no axes, no legend, the last point marked. */
export function sparkline(tokens: Tokens, values: readonly (number | null)[]): EChartsOption {
  const last = values.length - 1;
  return option({
    backgroundColor: 'transparent',
    animation: false,
    grid: { left: 2, right: 4, top: 4, bottom: 4 },
    xAxis: { type: 'category', show: false, data: values.map((_, i) => i) },
    yAxis: { type: 'value', show: false, scale: true },
    tooltip: { show: false },
    series: [
      {
        type: 'line',
        silent: true,
        symbol: 'circle',
        symbolSize: (_value: unknown, params: { dataIndex: number }) =>
          params.dataIndex === last ? 5 : 0,
        lineStyle: { width: 1.6, color: tokens.textPrimary },
        itemStyle: { color: tokens.textPrimary },
        data: [...values],
      },
    ],
  });
}
