export const machineStates = ['creating', 'starting', 'running', 'stopping', 'stopped', 'suspending', 'suspended', 'resuming', 'deleting', 'deleted', 'error'] as const;
export type MachineState = typeof machineStates[number];
export type ActionType = 'suspend' | 'resume' | 'start' | 'stop';
export type ActionState = 'submitting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown';
export type ActionSource = 'web' | 'telegram' | 'keepalive' | 'unknown';
export interface Account {
  id: string; label: string; userId: string; login: string; email: string;
  keySuffix: string; enabled: boolean; createdAt: string; updatedAt: string;
}
export interface Machine {
  id: string; name: string; orgId: string; state: MachineState;
  operationId: string | null; revision: number; autoSuspendAfterSeconds: number | null;
  autoSuspendedAt?: string; updatedAt: string; createdAt: string;
  spec: { vcpus: number; memMiB: number };
  runtime: { ready: boolean; processesPreserved?: boolean };
  /** Plan run limit in minutes; -1 or null means unlimited (paid plans). */
  maxRunMinutes: number | null;
  /** When the current run started, used to rotate before the run cap. */
  runStartedAt: string | null;
  /** While set and in the future, nothing can wake the machine. */
  cooldownUntil: string | null;
}
export interface AccountMachines {
  accountId: string; machines: Machine[]; checkedAt: string;
}
export interface Action {
  id: string; accountId: string; machineId: string; machineName: string;
  type: ActionType; source: ActionSource; state: ActionState; operationId: string | null; phase: string;
  errorCode: string | null; errorMessage: string | null;
  createdAt: string; updatedAt: string; processesPreserved: boolean | null;
}
export interface Session { username: string; authenticated: boolean; setupRequired: boolean; demo: boolean }
export interface ApiErrorBody { error: { code: string; message: string; retryable?: boolean } }
export const stateLabels: Record<MachineState, string> = {
  creating: 'Creating', starting: 'Starting', running: 'Running', stopping: 'Stopping',
  stopped: 'Stopped', suspending: 'Suspending', suspended: 'Suspended', resuming: 'Resuming',
  deleting: 'Deleting', deleted: 'Deleted', error: 'Error',
};
export const actionLabels: Record<ActionType, string> = {
  suspend: 'Suspend', resume: 'Resume', start: 'Start', stop: 'Stop',
};
export const actionSourceLabels: Record<ActionSource, string> = {
  web: 'From web', telegram: 'From Telegram', keepalive: 'From keepalive', unknown: 'Legacy record, source unknown',
};
