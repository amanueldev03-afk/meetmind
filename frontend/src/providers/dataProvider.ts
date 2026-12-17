import type {
  BaseRecord,
  DataProvider,
  DeleteOneParams,
  DeleteOneResponse,
  GetListParams,
  GetListResponse,
  GetOneParams,
  GetOneResponse,
  UpdateParams,
  UpdateResponse,
  CreateParams,
  CreateResponse,
} from '@refinedev/core';
import axios from 'axios';
import {
  apiClient,
  type AdminGroupRecord,
  type AdminUserRecord,
  type AuditLogRecord,
  type GroupMember,
  type MeetingAttendanceRecord,
  type MeetingRecord,
  type TelegramGroup,
} from '../types/api.types';

function endpoint(resource: string): string {
  if (resource.startsWith('/api/')) {
    return resource;
  }
  const normalized = resource.replace(/^\/+/, '');
  return `/api/${normalized}`;
}

function groupIdFromMeta(meta: Record<string, unknown> | undefined): string {
  const groupId = meta?.groupId;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new Error('A groupId is required to access this resource.');
  }
  return groupId;
}

export const dataProvider: DataProvider = {
  getList: async <TData extends BaseRecord = BaseRecord>({
    resource,
    meta,
  }: GetListParams): Promise<GetListResponse<TData>> => {
    if (resource === 'groups') {
      const response = await apiClient.get<{ groups: Array<Omit<TelegramGroup, 'telegramChatId'> & { telegramGroupId: string }> }>('/api/groups');
      return {
        data: response.data.groups.map((group) => ({
          ...group,
          telegramChatId: group.telegramGroupId,
        })) as unknown as TData[],
        total: response.data.groups.length,
      };
    }

    if (resource === 'groupMembers' || resource === 'members') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.get<{ members: GroupMember[] }>(
        `/api/groups/${encodeURIComponent(groupId)}/members`,
      );
      return {
        data: response.data.members as unknown as TData[],
        total: response.data.members.length,
      };
    }

    if (resource === 'meetings') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.get<{ meetings: MeetingRecord[] }>('/api/meetings', {
        params: { groupId },
      });
      return {
        data: response.data.meetings as unknown as TData[],
        total: response.data.meetings.length,
      };
    }

    if (resource === 'tasks') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.get<{ tasks: BaseRecord[] }>('/api/tasks', {
        params: { groupId },
      });
      return {
        data: response.data.tasks as TData[],
        total: response.data.tasks.length,
      };
    }

    if (resource === 'meetingAttendance') {
      const meetingId = meta?.meetingId;
      if (typeof meetingId !== 'string' || meetingId.length === 0) {
        throw new Error('A meetingId is required to fetch attendance.');
      }
      const response = await apiClient.get<{ attendance: MeetingAttendanceRecord[] }>(
        `/api/meetings/${encodeURIComponent(meetingId)}/attendance`,
      );
      return {
        data: response.data.attendance as unknown as TData[],
        total: response.data.attendance.length,
      };
    }

    if (resource === 'auditLogs') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.get<{ auditLogs: AuditLogRecord[] }>(
        `/api/groups/${encodeURIComponent(groupId)}/audit-logs`,
      );
      return {
        data: response.data.auditLogs as unknown as TData[],
        total: response.data.auditLogs.length,
      };
    }

    if (resource === 'adminGroups') {
      const response = await apiClient.get<{ groups: AdminGroupRecord[] }>('/api/admin/groups');
      return {
        data: response.data.groups as unknown as TData[],
        total: response.data.groups.length,
      };
    }

    if (resource === 'adminUsers') {
      const response = await apiClient.get<{ users: AdminUserRecord[] }>('/api/admin/users');
      return {
        data: response.data.users as unknown as TData[],
        total: response.data.users.length,
      };
    }

    const response = await apiClient.get<unknown>(endpoint(resource));
    const data =
      typeof response.data === 'object' && response.data !== null
        ? Object.values(response.data).find(Array.isArray) ?? []
        : [];
    return { data: data as TData[], total: data.length };
  },
  getOne: async <TData extends BaseRecord = BaseRecord>({
    resource,
    id,
    meta,
  }: GetOneParams): Promise<GetOneResponse<TData>> => {
    if (resource === 'groups') {
      const response = await apiClient.get<{
        groups: Array<Omit<TelegramGroup, 'telegramChatId'> & { telegramGroupId: string }>;
      }>('/api/groups');
      const group = response.data.groups.find((item) => item.id === String(id));
      if (!group) {
        throw new Error('Group not found.');
      }
      return {
        data: {
          ...group,
          telegramChatId: group.telegramGroupId,
        } as unknown as TData,
      };
    }

    if (resource === 'groupMembers' || resource === 'members') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.get<{ members: GroupMember[] }>(
        `/api/groups/${encodeURIComponent(groupId)}/members`,
      );
      const member = response.data.members.find((item) => item.userId === String(id));
      if (!member) {
        throw new Error('Group member not found.');
      }
      return { data: member as unknown as TData };
    }

    const response = await apiClient.get(endpoint(`${resource}/${encodeURIComponent(String(id))}`));
    return { data: response.data as TData };
  },
  update: async <TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    id,
    variables,
    meta,
  }: UpdateParams<TVariables>): Promise<UpdateResponse<TData>> => {
    if (resource === 'groups') {
      const response = await apiClient.patch<{ group: BaseRecord }>(
        `/api/groups/${encodeURIComponent(String(id))}`,
        variables,
      );
      return { data: response.data.group as TData };
    }

    if (resource === 'groupMembers' || resource === 'members') {
      const groupId = groupIdFromMeta(meta);
      const response = await apiClient.patch<{ membership: BaseRecord }>(
        `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(String(id))}/role`,
        variables,
      );
      return { data: response.data.membership as TData };
    }

    if (resource === 'meetings') {
      const response = await apiClient.patch<{ meeting: MeetingRecord }>(
        `/api/meetings/${encodeURIComponent(String(id))}/cancel`,
        variables,
      );
      return { data: response.data.meeting as unknown as TData };
    }

    const response = await apiClient.patch(
      endpoint(`${resource}/${encodeURIComponent(String(id))}`),
      variables,
    );
    return { data: response.data as TData };
  },
  create: async <TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    variables,
  }: CreateParams<TVariables>): Promise<CreateResponse<TData>> => {
    if (resource === 'meetings') {
      try {
        const response = await apiClient.post<{ meetings: MeetingRecord[] }>(
          endpoint(resource),
          variables,
        );
        const meeting = response.data.meetings[0];
        if (!meeting) {
          throw new Error('The server did not return the scheduled meeting.');
        }
        return { data: meeting as unknown as TData };
      } catch (error) {
        const serverError = axios.isAxiosError<{ error?: string }>(error)
          ? error.response?.data?.error
          : undefined;
        console.error('Meeting creation failed:', serverError ?? error);
        throw error;
      }
    }

    const response = await apiClient.post(endpoint(resource), variables);
    return { data: response.data as TData };
  },
  deleteOne: async <TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    id,
  }: DeleteOneParams<TVariables>): Promise<DeleteOneResponse<TData>> => {
    const response = await apiClient.delete(endpoint(`${resource}/${encodeURIComponent(String(id))}`));
    return { data: response.data as TData };
  },
  getApiUrl: () => apiClient.defaults.baseURL ?? '',
};