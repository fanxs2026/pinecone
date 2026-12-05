/**
 * 纯类型 / 常量层（2026-12-05 审计 P3-4：从 api-client.ts 抽取）。
 *
 * 这里只放 interface、type 别名与 `*_TYPES` 常量数组，**不含任何运行时请求逻辑**。
 * api-client.ts 通过 `export *` 原样对外导出，调用方 import 路径无需改动。
 */

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  skip: number;
  take: number;
}

export interface RegistrationPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  description?: string;
  createdAt: string;
}

export interface WorkspaceMember {
  id: string;
  userId: string;
  workspaceId: string;
  role: 'ADMIN' | 'MEMBER' | 'VIEWER';
  user: { id: string; email: string; name?: string };
}

export interface Idea {
  id: string;
  workspaceId: string;
  code?: string;
  title: string;
  description?: string;
  category?: string;
  status: string;
  tags?: string[];
  assignee?: { id: string; email: string; name?: string };
  assigneeName?: string;
  assigneeId?: string | null;
  createdBy: { id: string; email: string; name?: string };
  createdAt: string;
  updatedAt: string;
  // P0 (2026-08-14)：票数/评分/主题（列表与详情聚合返回）
  voteCount?: number;
  score?: { model: string; weightedScore: number; dimensions: Record<string, number> } | null;
  themes?: { id: string; title: string }[];
  /** 工作区自定义属性值，key 为字段定义的 key */
  customFields?: Record<string, unknown> | null;
}

export interface TodoItem {
  id: string;
  workspaceId: string;
  ideaId: string;
  title: string;
  description?: string | null;
  assigneeId: string;
  dueDate?: string | null;
  completedAt?: string | null;
  completedById?: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  assignee?: { id: string; email: string; name?: string | null };
  createdBy?: { id: string; email: string; name?: string | null };
}

export interface InviteCode {
  id: string;
  code: string;
  note?: string | null;
  maxUses: number;
  usedCount: number;
  expiresAt?: string | null;
  active: boolean;
  createdAt: string;
}

export interface WhitelistEntry {
  id: string;
  email: string;
  note?: string | null;
  createdAt: string;
}

export interface AdminUser {
  id: string;
  email: string;
  name?: string | null;
  active: boolean;
  /** 是否已绑定 TOTP 双因子（决定要不要显示「重置 MFA」） */
  totpEnabled?: boolean;
  createdAt: string;
  _count?: { workspaceMembers: number; createdIdeas: number };
}

export interface Release {
  id: string;
  workspaceId: string;
  name: string;
  version?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  stageDate?: string;
  productionDate?: string;
  status: string;
  totalCapacity?: number | null;
  createdAt: string;
  _count?: { features: number };
}

export interface CiBuildItem {
  id: string;
  name: string;
  status: 'SUCCESS' | 'FAILURE' | 'UNSTABLE' | 'ABORTED';
  branch: string | null;
  commit: string | null;
  url: string | null;
  releaseId: string | null;
  configName: string | null;
  testRunCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface CiGateStatus {
  blocked: boolean;
  gateEnabled: boolean;
  latest?: { status: string; name: string; url: string | null };
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'url' | 'select' | 'textarea' | 'number' | 'boolean';
  required?: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  default?: string | number | boolean;
}

export interface MarketplacePlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  tags?: string[];
  kind: 'WEBHOOK' | 'REPORT' | 'IMPORT' | 'KB' | 'OTHER';
  hooks: string[];
  functions?: string[];
  capabilities: ('config' | 'webhook-test' | 'report-templates' | 'kb-docx-export' | 'jira-import')[];
  configFields: PluginConfigField[];
  executable: boolean;
  installed: boolean;
  installedAt: string | null;
  configured: boolean;
}

export interface PluginConfigResponse {
  pluginId: string;
  configFields: PluginConfigField[];
  config: Record<string, unknown>;
  secretSet: Record<string, boolean>;
}

export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  sections: string[];
}

export interface KbExportSpace {
  id: string;
  name: string;
  description?: string | null;
  pageCount: number;
  updatedAt: string;
}

export interface JiraPreviewResult {
  jobId: string;
  columnHeaders: string[];
  rowCount: number;
  columns: { recognized: { column: string; field: string }[]; unknown: string[] };
  counts: { FEATURE: number; STORY: number; SUPPORT: number; skipped: number };
  samples: { row: number; entity?: string; title?: string; status?: string; skip?: string }[];
}

export interface Feature {
  id: string;
  workspaceId: string;
  code?: string;
  releaseId?: string | null;
  parentFeatureId?: string | null;
  isEpic?: boolean;
  title: string;
  description?: string;
  priority: string;
  status: string;
  tags?: string[];
  sortOrder: number;
  assignee?: { id: string; email: string; name?: string };
  assigneeName?: string;
  assigneeId?: string | null;
  createdBy?: { id: string; email: string; name?: string };
  release?: { id: string; name: string; version?: string; status?: string };
  stories?: Story[];
  _count?: { stories: number };
  effortEstimate?: number;
  effortUnit?: string;
  createdAt: string;
  updatedAt: string;
  // P0 (2026-08-14)：票数/评分/主题
  voteCount?: number;
  score?: { model: string; weightedScore: number; dimensions: Record<string, number> } | null;
  themes?: { id: string; title: string }[];
  /** 承诺完成日（YYYY-MM-DD） */
  dueDate?: string | null;
  /** 工作区自定义属性值，key 为字段定义的 key */
  customFields?: Record<string, unknown> | null;
}

export interface Story {
  id: string;
  workspaceId: string;
  featureId: string;
  releaseId?: string | null;
  sprintId?: string | null;
  code?: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  storyPoints?: number;
  priority: string;
  status: string;
  kind?: string; // FEATURE | DEFECT | CHORE（2026-08-15：缺陷/技术债子类型）
  sortOrder: number;
  assignee?: { id: string; email: string; name?: string };
  assigneeId?: string | null;
  createdBy?: { id: string; email: string; name?: string };
  feature?: { id: string; title: string };
  release?: { id: string; name: string; version?: string; status: string };
  estimateHours?: number;
  loggedHours?: number; // 2026-08-14：实际已记录工时合计（列表接口聚合返回）
  createdAt: string;
  updatedAt: string;
  parentId?: string | null;
  subtaskCount?: number;
  doneCount?: number;
  /** 承诺完成日（YYYY-MM-DD） */
  dueDate?: string | null;
  /** 工作区自定义属性值，key 为字段定义的 key */
  customFields?: Record<string, unknown> | null;
}

export interface TimeEntry {
  id: string;
  storyId: string;
  userId: string;
  description: string;
  hours: number | string; // Prisma Decimal serializes as string via JSON
  date: string;
  billable: boolean;
  user?: { id: string; email: string; name?: string };
  story?: { id: string; title: string; code?: string | null; parentId?: string | null };
  entity?: { type: string; label: string | null }; // 2026-08-14：无 story 的实体绑定工时（IDEA/FEATURE/SUPPORT）
}

export interface Workflow {
  id: string;
  workspaceId: string;
  name: string;
  entityType: 'IDEA' | 'FEATURE' | 'STORY';
  statuses: StoryStatus[];
}

export interface StoryStatus {
  id: string;
  name: string;
  color: string;
  type: string;
  sortOrder: number;
  wipLimit?: number | null;
  transitionsFrom?: StatusTransition[];
  transitionsTo?: StatusTransition[];
}

export interface StatusTransition {
  id: string;
  fromStatusId: string;
  toStatusId: string;
  fromStatus?: StoryStatus;
  toStatus?: StoryStatus;
  allowedRoles: string[];
}

export interface Comment {
  id: string;
  workspaceId: string;
  entityType: 'IDEA' | 'FEATURE' | 'STORY' | 'SUPPORT';
  entityId: string;
  content: string;
  userId: string;
  user: { id: string; email: string; name?: string };
  createdAt: string;
  updatedAt: string;
}

export interface CreateCommentPayload {
  entityType: string;
  entityId: string;
  content: string;
}

export interface AppNotification {
  id: string;
  workspaceId: string;
  userId: string;
  actor: { id: string; email: string; name?: string | null } | null;
  type: 'MENTION' | 'ASSIGNED' | 'STATUS_CHANGED';
  entityType: string;
  entityId: string;
  entityTitle?: string | null;
  snippet?: string | null;
  read: boolean;
  createdAt: string;
}

export interface HistoryEntry {
  id: string;
  workspaceId: string;
  userId: string | null;
  user: { id: string; email: string; name?: string } | null;
  entityType: string;
  entityId: string;
  action: string;
  metadata: any;
  createdAt: string;
}

export interface RelatedEntity {
  id: string;
  relationType: string;
  relatedEntityType: string;
  relatedEntityId: string;
  relatedTitle: string;
  relatedCode?: string | null;
  direction: 'source' | 'target';
}

export interface Support {
  id: string;
  workspaceId: string;
  code?: string;
  title: string;
  description?: string;
  status: string;
  type: string;
  severity?: string | null; // 缺陷严重度（type=DEFECT 时有效）
  rootCause?: string | null; // 缺陷根因（选填）
  discoveryPhase?: string | null; // 缺陷发现阶段 TEST|PRODUCTION|CUSTOMER（type=DEFECT 时有效，G1-P1）
  releaseId?: string | null;
  tags?: string[];
  assignee?: { id: string; email: string; name?: string };
  assigneeName?: string;
  assigneeId?: string | null;
  createdBy: { id: string; email: string; name?: string };
  createdAt: string;
  updatedAt: string;
  // P0 (2026-08-14)：票数/评分/主题
  voteCount?: number;
  score?: { model: string; weightedScore: number; dimensions: Record<string, number> } | null;
  themes?: { id: string; title: string }[];
  /** 承诺完成日（YYYY-MM-DD） */
  dueDate?: string | null;
  /** 工作区自定义属性值，key 为字段定义的 key */
  customFields?: Record<string, unknown> | null;
}

export interface TestRun {
  id: string;
  testCaseId: string;
  releaseId?: string | null;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'UNTESTED';
  actualResult?: string;
  supportId?: string | null;
  executedBy?: { id: string; email: string; name?: string };
  executedAt?: string;
  createdAt: string;
  support?: { id: string; code?: string; title: string; status: string };
  release?: { id: string; name: string; version?: string };
}

export interface TestCase {
  id: string;
  workspaceId: string;
  code?: string;
  title: string;
  description?: string;
  type: string;
  steps?: { order?: number; action?: string; expected?: string }[];
  expectedResult?: string;
  priority: string;
  status: string;
  storyId?: string | null;
  releaseId?: string | null;
  createdBy?: { id: string; email: string; name?: string };
  story?: { id: string; title: string; code?: string };
  release?: { id: string; name: string; version?: string };
  testRuns?: TestRun[];
  _count?: { testRuns: number };
  createdAt: string;
  updatedAt: string;
}

export interface Attachment {
  id: string;
  workspaceId: string;
  entityType: string;
  entityId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  storagePath: string;
  uploadedBy: { id: string; email: string; name?: string };
  category: 'FILE' | 'SCREENSHOT';
  createdAt: string;
}

export interface AutomationRule {
  id: string;
  workspaceId: string;
  name: string;
  entityType: string;
  trigger: 'CREATED' | 'STATUS_CHANGED' | 'ASSIGNED';
  triggerValue?: string | null;
  actions: Array<{ type: 'NOTIFY' | 'SET_STATUS'; target?: string; message?: string; status?: string }>;
  enabled: boolean;
  createdAt: string;
}

export const CUSTOM_FIELD_TYPES = ['TEXT', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'DATE', 'CHECKBOX', 'URL'] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_ENTITY_TYPES = ['IDEA', 'FEATURE', 'STORY', 'SUPPORT'] as const;

export type CustomFieldEntityType = (typeof CUSTOM_FIELD_ENTITY_TYPES)[number];

export interface CustomFieldOption {
  value: string;
  label: string;
}

export interface CustomFieldDef {
  id: string;
  workspaceId: string;
  entityType: CustomFieldEntityType;
  key: string;
  label: string;
  type: CustomFieldType;
  options: CustomFieldOption[] | null;
  isRequired: boolean;
  defaultValue?: unknown;
  description?: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomFieldQuota {
  used: number;
  limit: number;
}

export interface CustomFieldListResult {
  items: CustomFieldDef[];
  quota: CustomFieldQuota;
}

export interface CustomFieldInput {
  entityType: CustomFieldEntityType;
  key: string;
  label: string;
  type: CustomFieldType;
  options?: CustomFieldOption[];
  isRequired?: boolean;
  defaultValue?: unknown;
  description?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface ListFilters {
  status?: string[];
  priority?: string[];
  assigneeId?: string[];
  customFields?: Record<string, string[]>;
}

export interface SavedView {
  id: string;
  workspaceId: string;
  entityType: CustomFieldEntityType;
  name: string;
  filters: ListFilters;
  columns: string[] | null;
  isShared: boolean;
  createdById: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  isMine: boolean;
  createdBy?: { id: string; name?: string | null; email: string };
}

export interface Team {
  id: string;
  name: string;
  description?: string | null;
  memberCount?: number;
  members?: Array<{ userId: string; email: string; name?: string | null }>;
}

export type VcsProvider = 'GITHUB' | 'GITLAB' | 'GITEE';

export interface GithubConfigSummary {
  id: string;
  provider: VcsProvider;
  repoFullName: string;
  enabled: boolean;
  /** 是否已配置出站 API Token（2026-12-05 下沉社区版后支持） */
  hasAccessToken?: boolean;
  statusMap?: Record<string, string> | null;
  createdAt: string;
  _count?: { links: number };
}

export interface GithubLinkItem {
  id: string;
  githubType: 'COMMIT' | 'PR';
  prNumber?: number | null;
  commitSha?: string | null;
  title?: string | null;
  state?: string | null;
  url?: string | null;
  author?: string | null;
  createdAt: string;
  config?: { repoFullName: string };
}

export interface GithubConfigCreated {
  id: string;
  provider: VcsProvider;
  repoFullName: string;
  webhookSecret: string;
  webhookUrl: string;
}

export interface SlackConfigView {
  configured: boolean;
  enabled: boolean;
  teamId: string | null;
  teamName: string | null;
  defaultChannelId: string | null;
  hasBotToken: boolean;
  hasSigningSecret: boolean;
}

export interface SaveSlackConfigInput {
  teamId: string;
  teamName?: string;
  botToken?: string;
  signingSecret?: string;
  clearSigningSecret?: boolean;
  defaultChannelId?: string;
  enabled?: boolean;
}

export interface ApiTokenItem {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ApiTokenCreated {
  token: string;
  id: string;
  name: string;
  prefix: string;
  expiresAt: string | null;
}

export interface QueryResultItem {
  entityType: 'STORY' | 'FEATURE' | 'SUPPORT' | 'IDEA';
  id: string;
  code: string | null;
  title: string;
  status: string;
  assigneeId?: string | null;
  assigneeName?: string | null;
  dueDate?: string | null;
  priority?: string;
  severity?: string | null;
  updatedAt: string;
}

export interface QueryResponse {
  total: number;
  items: QueryResultItem[];
  warnings: string[];
  parseErrors: string[];
}

export interface Sprint {
  id: string;
  releaseId?: string | null;
  name: string;
  startDate?: string | null;
  endDate?: string | null;
  goal?: string | null;
  status: string;
  sortOrder?: number;
  storyCount?: number;
  doneCount?: number;
  totalPoints?: number;
}

export interface SearchResultItem {
  entityType: 'STORY' | 'IDEA' | 'FEATURE' | 'SUPPORT';
  id: string;
  code?: string | null;
  title: string;
  status: string;
  parentId?: string | null;
}

export interface ShareLinkView {
  workspaceName: string;
  entityType: string;
  entity: any;
  brandTitle?: string | null;
  brandColor?: string | null;
  viewMode?: string;
  // P1-D：RELEASE 叙事视图增强
  featureGroups?: { key: string; label: string; items: any[] }[];
  releaseMeta?: { milestone?: string | null; narrative?: string | null };
  releases?: { id: string; name: string; version?: string | null; status: string; milestone?: string | null; startDate?: string | null; endDate?: string | null; _count?: { features: number } }[];
}

export interface OkrLinkedEntity {
  id: string;
  entityType: string;
  entityId: string;
  entity?: { id: string; title: string; code?: string; status?: string };
}

export interface OkrKeyResult {
  id: string;
  objectiveId: string;
  title: string;
  target?: string | null;
  sortOrder: number;
  progress: number;
  itemCount: number;
  linked: OkrLinkedEntity[];
}

export interface OkrObjective {
  id: string;
  title: string;
  period?: string | null;
  status: string;
  progress: number;
  keyResults: OkrKeyResult[];
}

export interface OkrEntityLink {
  keyResultItemId: string;
  keyResultId: string;
  keyResultTitle: string;
  keyResultTarget?: string | null;
  objectiveId: string;
  objectiveTitle: string;
  objectivePeriod?: string | null;
  objectiveStatus: string;
}

export interface SprintProgressItem {
  id: string;
  name: string;
  status: string;
  total: number;
  done: number;
  percent: number;
}

export interface TrendPoint {
  date: string;
  [key: string]: number | string;
}

export interface ReportsOverview {
  days: number;
  sprintProgress: SprintProgressItem[];
  testTrend: TrendPoint[];
  defectTrend: TrendPoint[];
}

export interface BurndownPoint {
  date: string;
  remaining: number;
  ideal: number;
}

export interface BurndownReport {
  sprint: { id: string; name: string; status: string; startDate: string | null; endDate: string | null };
  metric: 'points' | 'hours';
  totalScope: number;
  totalDays: number;
  points: BurndownPoint[];
}

export interface VelocityItem {
  id: string;
  name: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  completedPoints: number;
  completedCount: number;
  avgPoints: number;
}

export interface VelocityReport {
  window: number;
  items: VelocityItem[];
  totals: { sprints: number; points: number; count: number; avgPerSprint: number };
}

export interface TimeReportItem {
  key: string;
  estimatedHours: number;
  actualHours: number;
  variance: number;
}

export interface TimeReport {
  groupBy: 'person' | 'feature' | 'release';
  items: TimeReportItem[];
  totals: { estimatedHours: number; actualHours: number };
}

export interface DiscoveryReport {
  topEntities: Array<{ type: 'IDEA' | 'SUPPORT' | 'FEATURE'; items: Array<{ id: string; title: string; votes: number }> }>;
  themes: Array<{ id: string; title: string; color: string | null; entityCount: number; votes: number }>;
  scoreDistribution: Array<{
    model: string;
    count: number;
    avg: number;
    max: number;
    min: number;
    distribution: Array<{ label: string; count: number }>;
  }>;
  conversion: {
    total: number;
    defectCount: number;
    defectRate: number;
    openDefects: number;
    severity: Record<string, number>;
    phases: Record<string, number>;
  };
}

export interface ReleaseQuality {
  id: string;
  name: string;
  version: string | null;
  status: string;
  startDate: string | null;
  endDate: string | null;
  productionDate: string | null;
  testStats: { total: number; pass: number; fail: number; blocked: number; untested: number; passRate: number };
  defects: {
    total: number;
    open: number;
    severity: Record<string, number>;
    testFound: number;
    escaped: number;
    escapeRate: number;
    mttrHours: number;
  };
}

export interface QualityReport {
  releases: ReleaseQuality[];
  selected: ReleaseQuality | null;
}

export interface CoverageRelease {
  id: string;
  name: string;
  version: string | null;
  total: number;
  covered: number;
  rate: number;
}

export interface CoverageReport {
  total: number;
  covered: number;
  coverageRate: number;
  byRelease: CoverageRelease[];
  byType: Array<{ type: string; total: number; covered: number; rate: number }>;
  uncovered: Array<{ id: string; code: string | null; title: string; release: string | null }>;
}

export interface PivotCell {
  colKey: string;
  value: number;
}

export interface PivotMatrix {
  entity: string;
  rowField: string;
  colField: string;
  rowKeys: string[];
  colKeys: string[];
  matrix: Array<{ rowKey: string; cells: PivotCell[]; rowTotal: number }>;
  colTotals: Array<{ colKey: string; value: number }>;
  grandTotal: number;
}

export interface DashboardCard {
  id: string;
  type: 'VELOCITY' | 'TIME' | 'DISCOVERY' | 'QUALITY';
  title?: string;
  params?: Record<string, unknown>;
}

export interface Dashboard {
  id: string;
  workspaceId: string;
  name: string;
  config: { cards: DashboardCard[] };
  createdAt: string;
  updatedAt: string;
}

export interface ReportSubscription {
  id: string;
  workspaceId: string;
  name: string;
  schedule: 'DAILY' | 'WEEKLY';
  enabled: boolean;
  createdAt: string;
}

export interface ImportJobSummary {
  id: string;
  entityType: string;
  fileName: string;
  rowCount: number;
  status: 'PREVIEW' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  successCount: number;
  failCount: number;
  createdAt: string;
  completedAt?: string;
}

export interface ImportJobDetail extends ImportJobSummary {
  columnHeaders: string[];
  preview: Record<string, string>[];
  errors?: { row: number; message: string }[];
}

export interface ImportRunResult {
  id: string;
  status: ImportJobDetail['status'];
  successCount: number;
  failCount: number;
  errors: { row: number; message: string }[];
}

export interface ImportableField {
  field: string;
  label: string;
  required: boolean;
  custom: boolean;
  type: string;
  options: string[];
}

export interface TrashItem {
  id: string;
  code?: string | null;
  title: string;
  deletedAt: string;
}

export interface TrashBundle {
  ideas: TrashItem[];
  features: TrashItem[];
  stories: TrashItem[];
  supports: TrashItem[];
  testCases: TrashItem[];
}

export interface GanttRelease {
  id: string;
  name: string;
  version?: string | null;
  status: string;
  startDate?: string | null;
  endDate?: string | null;
  stageDate?: string | null;
  productionDate?: string | null;
  dependsOnId?: string | null;
  dependsOnName?: string | null;
  storyCount: number;
  featureCount: number;
  supportCount: number;
}

export interface AiSummaryResult {
  source: 'llm' | 'template';
  summary: string;
}

export interface KbAskSource {
  pageId: string;
  title: string;
  slug: string;
  excerpt: string;
}

export interface KbAskResult {
  source: 'llm' | 'no-key' | 'degraded' | 'empty';
  answer: string;
  sources: KbAskSource[];
}

export interface AiAskEntity {
  entityType: string;
  id: string;
  code: string | null;
  title: string;
  status: string | null;
}

export interface AiAskKb {
  pageId: string;
  title: string;
  slug: string;
  excerpt: string;
}

export interface AiAskResult {
  source: 'llm' | 'no-key' | 'degraded' | 'empty';
  /** qa = 语义问答；query = 结构化查询（2026-12-05） */
  mode?: 'qa' | 'query';
  answer: string;
  entities: AiAskEntity[];
  kb: AiAskKb[];
  appliedFilter?: Record<string, unknown>;
  filterSummary?: string;
  warnings?: string[];
  queryTotal?: number;
}

export interface AiBuildAction {
  op: 'create_story' | 'update_status';
  title?: string;
  description?: string;
  featureCode?: string;
  entityType?: string;
  entityCode?: string;
  status?: string;
}

export interface AiBuildPreview {
  source: 'llm' | 'no-key' | 'empty' | 'invalid';
  actions: AiBuildAction[];
  warnings: string[];
  previewToken: string | null;
  expiresAt: string | null;
  message?: string;
}

export interface AiBuildExecuteResult {
  summary: { total: number; succeeded: number; failed: number };
  results: Array<{
    index: number;
    ok: boolean;
    message: string;
    code?: string | null;
    entityId?: string;
  }>;
}

export interface AiConfigView {
  configured: boolean;
  source: 'db' | 'env' | 'none';
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  apiKeyMasked: string | null;
}

export interface SaveAiConfigPayload {
  baseUrl?: string;
  model?: string;
  /** 留空 = 保留已存 key */
  apiKey?: string;
  clearApiKey?: boolean;
  enabled?: boolean;
}

export interface AiTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  model?: string;
}

export interface AiClusterItem {
  entityType: 'SUPPORT' | 'IDEA';
  entityId: string;
}

export interface AiClusterSuggestion {
  title: string;
  summary: string;
  items: AiClusterItem[];
}

export interface AiClusterResult {
  source: 'llm' | 'heuristic' | 'empty';
  suggestions: AiClusterSuggestion[];
}

export interface AiInsight {
  kind: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  count: number;
}

export interface AiInsightsResult {
  source: 'llm' | 'rules';
  insights: AiInsight[];
  summary: string | null;
  doneStories: number;
}

export interface AiWeeklyReport {
  source: 'llm' | 'template';
  period: { from: string; to: string };
  report: string;
}

export interface JunitImportReport {
  parsed: number;
  matched: number;
  created: number;
  runs: number;
  summary: { PASS: number; FAIL: number; BLOCKED: number };
  detail: { name: string; status: string; action: 'matched' | 'created'; testCaseCode?: string | null }[];
  errors: { name: string; message: string }[];
}

export interface TestPlanSummary {
  id: string;
  name: string;
  status: string;
  releaseId?: string | null;
  _count: { cases: number };
  release?: { name: string; version?: string | null } | null;
}

export interface TestPlanDetail extends TestPlanSummary {
  description?: string | null;
  cases: { id: string; testCase: { id: string; code?: string | null; title: string; type: string; priority: string } }[];
  progress: { total: number; PASS: number; FAIL: number; BLOCKED: number; UNTESTED: number; passRate: number };
}

export interface TestPlanWalkthroughItem {
  index: number;
  testCaseId: string;
  code?: string | null;
  title: string;
  type: string;
  priority: string;
  description?: string | null;
  expectedResult?: string | null;
  steps?: { order?: number; action?: string; expected?: string }[] | null;
  runId?: string | null;
  status: string;
  actualResult?: string | null;
  supportId?: string | null;
}

export interface TestPlanWalkthrough {
  plan: { id: string; name: string; description?: string | null; status: string; release?: { id: string; name: string; version?: string | null } | null };
  total: number;
  items: TestPlanWalkthroughItem[];
}

export interface KbSpace {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  sortOrder: number;
  visibility?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  _count?: { pages: number };
}

export interface KbPage {
  id: string;
  workspaceId: string;
  spaceId?: string;
  parentId?: string;
  path?: string;
  sortOrder: number;
  title: string;
  slug: string;
  content?: any; // Tiptap JSON
  contentText?: string;
  status: string; // draft | published | archived
  version: number;
  visibility?: string; // SPACE | PRIVATE（G1 P1-B）
  allowedRoleIds?: string[]; // PRIVATE 时可见角色
  authorId: string;
  updaterId?: string;
  author: { id: string; email: string; name?: string };
  updater?: { id: string; email: string; name?: string };
  tags?: { tag: KbTag }[];
  space?: KbSpace;
  createdAt: string;
  updatedAt: string;
  _count?: { children: number; comments: number };
}

export interface KbPageLink {
  id: string;
  pageId: string;
  entityType: string;
  entityId: string;
  linkType: string;
  entityTitle?: string | null;
  createdAt: string;
}

export interface KbPageVersion {
  id: string;
  version: number;
  contentSnapshot?: any;
  editor?: { id: string; email: string; name?: string };
  createdAt: string;
}

export interface EntitySearchItem {
  id: string;
  title: string;
  code?: string | null;
  status?: string | null;
}

export interface KbPageTreeNode {
  id: string;
  title: string;
  slug: string;
  parentId?: string;
  path?: string;
  sortOrder: number;
  status: string;
  spaceId?: string;
  _count?: { children: number };
}

export interface KbComment {
  id: string;
  workspaceId: string;
  pageId: string;
  parentId?: string;
  authorId: string;
  body: string;
  author: { id: string; email: string; name?: string };
  createdAt: string;
  updatedAt: string;
}

export interface KbTag {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  color?: string;
  _count?: { pages: number };
}

export interface EntityStat {
  total: number;
  open: number;
}

export interface DashboardStats {
  entities: {
    ideas: EntityStat;
    features: EntityStat;
    stories: EntityStat;
    supports: EntityStat;
    releases: EntityStat;
  };
  thisWeek: { created: number };
  thisMonth: { hours: number };
  recentActivities: Array<{
    id: string;
    entityType: string;
    entityId: string;
    entityCode: string | null;
    entityTitle: string | null;
    action: string;
    metadata: Record<string, unknown> | null;
    createdAt: string;
    user: { id: string; email: string; name?: string } | null;
  }>;
}

export interface SsoProvider {
  providerType?: string;
  idpMetadataXml?: string | null;
  spEntityId?: string | null;
  id: string;
  name: string;
  issuer?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  scopes?: string | null;
  domainWhitelist?: string[] | null;
  active?: boolean;
  createdAt?: string;
}

export interface SsoProviderInput {
  name: string;
  type?: 'OIDC' | 'SAML';
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  idpMetadataXml?: string;
  spEntityId?: string;
  domainWhitelist?: string[];
  active?: boolean;
}

export interface ScimConfig {
  enabled: boolean;
  groupRoleMappings?: Array<{ groupName: string; role: string }>;
  endpoint: string;
  hasToken: boolean;
}

export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events?: string[] | null;
  format?: string;
  active?: boolean;
  lastStatus?: string | null;
  lastDeliveredAt?: string | null;
  createdAt?: string;
}

export interface AuditLogEntry {
  id: string;
  userId?: string | null;
  userEmail?: string | null;
  /** 2026-08-19：操作人姓名（后端已扁平化返回） */
  userName?: string | null;
  workspaceId?: string | null;
  workspaceName?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  /** 2026-08-19：实体业务编号（如 {SLUG}-{P}-{SEQ} / {WS}-TC-{seq}） */
  entityCode?: string | null;
  /** 2026-08-19：实体标题（code 为空时的可读兜底） */
  entityTitle?: string | null;
  details?: Record<string, unknown> | null;
  ip?: string | null;
  createdAt: string;
}

export interface AuditQueryResult {
  items: AuditLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ScoringConfig {
  model: 'RICE' | 'ICE' | 'CUSTOM';
  dimensions: { key: string; label: string; weight: number; scale: number }[];
}

export interface Theme {
  id: string;
  workspaceId: string;
  title: string;
  description?: string | null;
  color?: string | null;
  linkedCount: number;
  voteCount: number;
  entities: { entityType: string; entityId: string; title: string }[];
  createdAt: string;
}

export interface FeedbackPortalItem {
  id: string;
  code?: string | null;
  title: string;
  description?: string | null;
  status: string;
  tags?: string[];
  voteCount: number;
  themes: string[];
  createdAt: string;
}

export interface FeedbackPortalView {
  workspaceName: string;
  requireEmail: boolean;
  target: 'SUPPORT' | 'IDEA';
  items: FeedbackPortalItem[];
}

export interface FeedbackPortalSettings {
  enabled: boolean;
  token: string | null;
  requireEmail: boolean;
  target: 'SUPPORT' | 'IDEA';
  portalUrl: string | null;
}

export interface SmtpConfigView {
  configured: boolean;
  source: 'db' | 'env' | 'none';
  host?: string;
  port?: number;
  user?: string;
  from?: string;
  hasPass: boolean;
}
