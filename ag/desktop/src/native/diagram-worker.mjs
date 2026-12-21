// A bounded, stateless worker. Never paint Mermaid into the desktop DOM.
// Only the program is bundled as code. The entire model output is data.
import { renderMermaidSVG } from 'beautiful-mermaid'

self.onmessage = ({ data }) => {
  try {
    const { code, dark } = data
    const text = code
      .trim()
      .replace(/^\s*%%(?!\{).*$/gm, '')
      .trim()
    if (
      !text ||
      text.length > 24000 ||
      text.split(/[\n;]/).length > 360 ||
      !/^(?:(?:graph|flowchart)\s+(?:TD|TB|LR|BT|RL)|stateDiagram(?:-v2)?|classDiagram|erDiagram|sequenceDiagram|xychart(?:-beta)?)(?:[\s;]|$)/i.test(
        text
      ) ||
      /%%\{|(?:^|[;\n])\s*(?:click|link|callback)\s|(?:https?|data|javascript):|url\s*\(|@import/i.test(text)
    )
      throw Error()
    const theme = dark
      ? {
          bg: '#18191b',
          fg: '#f4f4f1',
          line: '#acaeae',
          accent: '#54caba',
          border: '#898d8f',
          muted: '#bcc0c0',
          surface: '#242628'
        }
      : {
          bg: '#ffffff',
          fg: '#131516',
          line: '#777e80',
          accent: '#097b70',
          border: '#737879',
          muted: '#515758',
          surface: '#f6f7f6'
        }
    const svg = renderMermaidSVG(text, {
      ...theme,
      font: 'Consolas',
      padding: 28,
      nodeSpacing: 28,
      layerSpacing: 48,
      interactive: false
    }).replace(/^\s*@import url\('https:\/\/fonts\.googleapis\.com\/[^'\n]*'\);\s*$/gm, '')
    if (svg.length > 2400000) throw Error()
    self.postMessage({ svg })
  } catch {
    self.postMessage({ failure: true })
  }
}
