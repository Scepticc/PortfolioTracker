export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  ASSETS: Fetcher;
  RP_NAME: string;
  SETUP_TOKEN?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  MOCK_PRICES?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

export interface Session {
  idHash: string;
  createdAt: number;
  lastSeenAt: number;
  authAt: number;
  method: string;
}

export type AppEnv = { Bindings: Env; Variables: { session: Session } };
