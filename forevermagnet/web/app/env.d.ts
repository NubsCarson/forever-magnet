declare const __FM_SURFPOOL_WALLET__: boolean;

interface ViteTypeOptions {
  strictImportMetaEnv: unknown;
}

interface ImportMetaEnv {
  readonly VITE_FM_GENESIS_HASH?: string;
  readonly VITE_FM_RPC_URL?: string;
  readonly VITE_FM_RPC_WS_URL?: string;
  readonly VITE_FM_HISTORY_RPC_URL?: string;
  readonly VITE_FM_GATEWAY_URL?: string;
  readonly VITE_FM_WEB_SEED_GATEWAY_URL?: string;
  readonly VITE_FM_STREAMED_WEB_SEEDS?: string;
  readonly VITE_FM_WORKSPACE_ROOT?: string;
  readonly VITE_FM_WORKSPACE_OWNER?: string;
  readonly VITE_FM_DONATION_ADDRESS?: string;
  readonly VITE_FM_SERVICE_FEE_RECIPIENT?: string;
  readonly VITE_FM_UPLOAD_FEE_ORIGIN?: string;
}
