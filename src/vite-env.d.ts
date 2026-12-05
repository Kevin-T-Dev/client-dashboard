/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  /** Assistant server, e.g. https://kelly-assistant.onrender.com. Defaults to localhost:3000 in dev. */
  readonly VITE_ASSISTANT_API_URL?: string
}
