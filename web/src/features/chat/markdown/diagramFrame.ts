// Runs only inside /diagram-frame.html, whose Content-Security-Policy lets nothing load. mermaid fetches while it
// draws (image shapes, <img> in labels, url() in styles and themeCSS, sequence actor icons...), so it never runs
// in the app's own page: the browser enforces this, whatever the spelling.
import mermaid from 'mermaid'

export type Draw = (id: string, code: string, dark: boolean) => Promise<string>

declare global {
  interface Window {
    keraDraw?: Draw
  }
}

window.keraDraw = async (id, code, dark) => {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', suppressErrorRendering: true })
  return (await mermaid.render(id, code)).svg
}
