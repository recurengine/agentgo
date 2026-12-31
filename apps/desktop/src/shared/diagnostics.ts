export const SUPPORT_EMAIL = 'dev@agentgo.club';

export interface DiagnosticLogInfo {
  directory: string;
  file: string;
}

export interface OpenLogDirectoryResult {
  directory: string;
  opened: boolean;
}

export interface ComposeFeedbackMailPayload {
  subject: string;
  body: string;
}
