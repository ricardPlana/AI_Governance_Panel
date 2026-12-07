/**
 * Response shapes for the GitHub Copilot endpoints this collector uses.
 *
 * Hand-written rather than generated: only the fields the panel consumes are declared, so an
 * upstream addition is ignored rather than breaking the build, while an upstream *removal* shows
 * up as a parser test failure against the fixtures.
 *
 * Documented at docs.github.com/en/rest/copilot — see PLAN.md §2.1.
 */

export interface SeatAssignee {
  readonly login: string;
  readonly id: number;
}

export interface CopilotSeat {
  readonly assignee: SeatAssignee;
  readonly created_at: string;
  readonly updated_at?: string;
  readonly last_activity_at: string | null;
  readonly last_activity_editor?: string | null;
  readonly pending_cancellation_date?: string | null;
  readonly plan_type?: string;
}

export interface SeatsPage {
  readonly total_seats: number;
  readonly seats: readonly CopilotSeat[];
}

export interface LanguageBreakdown {
  readonly name: string;
  readonly total_engaged_users: number;
  readonly total_code_suggestions?: number;
  readonly total_code_acceptances?: number;
  readonly total_code_lines_suggested?: number;
  readonly total_code_lines_accepted?: number;
}

export interface ModelBreakdown {
  readonly name: string;
  readonly is_custom_model?: boolean;
  readonly total_engaged_users: number;
  readonly languages?: readonly LanguageBreakdown[];
  readonly total_chats?: number;
  readonly total_chat_insertion_events?: number;
  readonly total_chat_copy_events?: number;
  readonly total_pr_summaries_created?: number;
}

export interface EditorBreakdown {
  readonly name: string;
  readonly total_engaged_users: number;
  readonly models?: readonly ModelBreakdown[];
}

export interface FeatureBlock {
  readonly total_engaged_users: number;
  readonly editors?: readonly EditorBreakdown[];
  readonly repositories?: readonly EditorBreakdown[];
  readonly models?: readonly ModelBreakdown[];
}

export interface CopilotMetricsDay {
  readonly date: string;
  readonly total_active_users: number;
  readonly total_engaged_users: number;
  readonly copilot_ide_code_completions?: FeatureBlock;
  readonly copilot_ide_chat?: FeatureBlock;
  readonly copilot_dotcom_chat?: FeatureBlock;
  readonly copilot_dotcom_pull_requests?: FeatureBlock;
}

/** One entry of `GET /orgs/{org}/members`. Every member holds a GitHub Enterprise Cloud seat. */
export interface OrgMember {
  readonly login: string;
  readonly id: number;
  /** `User` for a person. Anything else takes no seat. */
  readonly type?: string;
}
