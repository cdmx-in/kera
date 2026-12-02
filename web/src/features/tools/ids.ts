// Model presets list tool servers as "server:<id>" (and builtins as
// "builtin:<name>"); GET /api/v1/tools/ and integrations use the bare server
// id. The composer keeps bare ids so one server is one checkbox.
export const toolKey = (id: string) => id.replace(/^server:/, '')

// Tool server ids may contain ":" (e.g. "mcp:sheets"); keep it literal in paths.
export const seg = (id: string) => encodeURIComponent(id).replace(/%3A/gi, ':')

/** The person connects this app themselves: with their own sign-in (user_oauth) or a key of their own (user_key). */
export const perUser = (s: { auth_type?: string }) => s.auth_type === 'user_oauth' || s.auth_type === 'user_key'
