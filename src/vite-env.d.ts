/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GITHUB_REPO_URL?: string;
  readonly VITE_CONTACT_EMAIL?: string;
  readonly VITE_TRAPDOOR_ENDPOINT?: string;
  readonly VITE_WEB3FORMS_KEY?: string;
  readonly VITE_GOATCOUNTER_URL?: string;
  readonly VITE_ANALYTICS_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
