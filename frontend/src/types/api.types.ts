import axios from 'axios';

declare module 'axios' {
  interface AxiosRequestConfig<D = any, P = any> {
    authSessionRevision?: number;
  }

  interface InternalAxiosRequestConfig<D = any, P = any> {
    authSessionRevision?: number;
  }
}

export type GroupRole = 'OWNER' | 'MANAGER' | 'MEMBER';

export interface UserProfile {
  id: string;
  displayName: string;
  email: string | null;
  telegramUserId: string | null;
  telegramUsername: string | null;
  avatarUrl: string | null;
  isSystemAdmin: boolean;
  createdAt: string;
}

export interface GroupMembership {
  groupId: string;
  role: GroupRole;
}

export interface TelegramGroup {
  id: string;
  title: string;
  telegramChatId: string;
  retentionDays: number;
  role: GroupRole;
}

export interface GroupMember {
  userId: string;
  displayName: string;
  telegramUsername: string | null;
  avatarUrl: string | null;
  role: GroupRole;
  lastVerifiedAt: string;
}

export type MeetingStatus = 'SCHEDULED' | 'LIVE' | 'ENDING' | 'ENDED' | 'CANCELLED';

export interface MeetingRecord {
  id: string;
  groupId: string;
  createdById: string | null;
  creatorDisplayName: string | null;
  title: string;
  agenda: string | null;
  status: MeetingStatus;
  scheduledAt: string;
  startedAt: string | null;
  endedAt: string | null;
  seriesId: string | null;
  isRecurring: boolean;
  expiresAt: string | null;
  livekitRoomName: string | null;
  recordAudio: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingAttendanceRecord {
  userId: string | null;
  displayName: string | null;
  telegramUsername: string | null;
  avatarUrl: string | null;
  participantName: string | null;
  joinedAt: string;
  leftAt: string | null;
  durationSeconds: number | null;
}

export interface SharedFileRecord {
  id: string;
  meetingId: string;
  uploadedById: string | null;
  fileName: string;
  fileUrl: string;
  cloudinaryPublicId: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  createdAt: string;
  uploaderName?: string | null;
}

export interface VisualInsightRecord {
  timestamp: string;
  topic: string;
  visualDescription: string;
}

export interface ParticipantContributionRecord {
  userName: string;
  spokenSummary: string;
  visualOrDemoActions: string;
  assignedTasksCount: number;
}

export interface MeetingArtifactRecord {
  id: string;
  meetingId: string;
  status: 'PENDING' | 'PROCESSING' | 'TRANSCRIBING' | 'SUMMARIZING' | 'COMPLETED' | 'FAILED';
  audioCloudinaryUrl: string | null;
  transcriptJson: {
    text?: string;
    speakerSegments?: Array<{
      start: number;
      end: number;
      text: string;
      speakerId: string | null;
    }>;
  } | null;
  summaryMd: string | null;
  decisionsJson: {
    decisions?: Array<{ title: string; rationale: string }>;
    visualInsights?: VisualInsightRecord[];
    participantContributions?: ParticipantContributionRecord[];
    carriedOverUpdates?: Array<{ title: string; statusNote: string }>;
    keyDecisions?: string[];
    carryOverStatus?: Array<{ title: string; status: 'NEW' | 'CARRIED_OPEN' | 'CLOSED' }>;
  } | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActionItemRecord {
  id: string;
  meetingId: string;
  artifactId?: string | null;
  assigneeId: string | null;
  assigneeName?: string | null;
  title: string;
  description: string | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'UNRESOLVED';
  dueAt: string | null;
  meetingTitle?: string;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  groupId: string | null;
  actorId: string | null;
  action: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actorDisplayName: string | null;
  actorTelegramUsername: string | null;
}

export interface AdminOverview {
  totalUsers: number;
  totalGroups: number;
  totalMeetings: number;
  totalAiMinutesUsed: number;
}

export interface AdminGroupRecord {
  id: string;
  telegramGroupId: string;
  title: string;
  retentionDays: number;
  monthlyAiQuotaMinutes: number;
  usedAiMinutes: number;
  isSuspended: boolean;
  createdAt: string;
  memberCount: number;
  ownerId: string | null;
  ownerDisplayName: string | null;
  ownerTelegramUsername: string | null;
}

export interface AdminUserRecord {
  id: string;
  displayName: string;
  telegramUserId: string | null;
  telegramUsername: string | null;
  isSystemAdmin: boolean;
  isBanned: boolean;
  createdAt: string;
}

export interface AuthIdentity {
  user: UserProfile;
  memberships: GroupMembership[];
}

export interface AuthResponse extends AuthIdentity {
  token: string;
}

export const AUTH_TOKEN_KEY = 'meetmind.auth.token';
export const AUTH_USER_KEY = 'meetmind.auth.user';
export const AUTH_MEMBERSHIPS_KEY = 'meetmind.auth.memberships';
export const SELECTED_GROUP_KEY = 'meetmind.selectedGroupId';

let authSessionRevision = 0;

export interface AuthSessionSnapshot {
  token: string | null;
  revision: number;
}

export function captureAuthSession(): AuthSessionSnapshot {
  return {
    token: localStorage.getItem(AUTH_TOKEN_KEY),
    revision: authSessionRevision,
  };
}

export function isAuthSessionCurrent(session: AuthSessionSnapshot): boolean {
  return (
    session.revision === authSessionRevision &&
    session.token === localStorage.getItem(AUTH_TOKEN_KEY)
  );
}

export function beginAuthSession(): number {
  authSessionRevision += 1;
  return authSessionRevision;
}

function getApiBaseUrl(): string | undefined {
  const configuredUrl = import.meta.env.VITE_API_URL?.trim();
  if (!import.meta.env.PROD) {
    return configuredUrl || undefined;
  }
  if (!configuredUrl) {
    throw new Error('VITE_API_URL must be set to the HTTPS API origin for production builds.');
  }

  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error('VITE_API_URL must be a valid absolute HTTPS API origin.');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('VITE_API_URL must contain only an HTTPS API origin in production.');
  }

  return url.origin;
}

export const apiClient = axios.create({
  baseURL: getApiBaseUrl() ?? '',
});

apiClient.interceptors.request.use((config) => {
  config.authSessionRevision ??= authSessionRevision;
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export function saveIdentity(identity: AuthIdentity): void {
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(identity.user));
  localStorage.setItem(AUTH_MEMBERSHIPS_KEY, JSON.stringify(identity.memberships));
}

export function clearAuthStorage(): void {
  beginAuthSession();
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_USER_KEY);
  localStorage.removeItem(AUTH_MEMBERSHIPS_KEY);
  localStorage.removeItem(SELECTED_GROUP_KEY);
}
