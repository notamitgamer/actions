export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_URL: string;
  ALLOWED_USER_ID: string;
  ALLOWED_ORGS: string;
  TZ_OFFSET_MINUTES: string;
  HF_BUCKET: string;
  GITHUB_API_URL?: string; // test hook: point at a mock GitHub
  // secrets
  SESSION_SECRET: string;
  GITHUB_APP_ID: string;
  GITHUB_PRIVATE_KEY: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_WEBHOOK_SECRET: string;
  ARCHIVE_TOKEN?: string;
  HF_TOKEN?: string;
  DISCORD_WEBHOOK_URL?: string;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
