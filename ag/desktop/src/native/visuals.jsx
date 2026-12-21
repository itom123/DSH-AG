import { bindImageViewport } from './viewport.mjs'
import { chartData } from './chart-data.mjs'
import { paintChart } from './chart.mjs'
import { canvasPNG, checkedSVG, diagram, png, saveVisual } from './diagram.mjs'
import { language, onLanguageChange, tr } from '../i18n.ts'

const darkMode = () => document.body.hasAttribute('data-ds-dark-theme')
function onMode(change) {
  const observer = new MutationObserver(change)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  return () => observer.disconnect()
}

export function installVisuals(ctx, React, { Icon }, { useModalLayer }) {
  const { createElement: h, useRef, useState, useEffect, useSyncExternalStore } = React
  function Surface({ model, refTo, fail, loaded }) {
    const canvas = useRef(null)
    useEffect(() => {
      if (!model.chart) return
      try {
        refTo.current = canvas.current
        const destroy = paintChart(canvas.current, model.chart, model.dark)
        loaded()
        return destroy
      } catch {
        fail()
      }
    }, [model])
    if (model.chart)
      return (
        <div className="ag-visual-plot">
          <canvas role="img" aria-label={model.title} ref={canvas} />
        </div>
      )
    return (
      <img ref={refTo} src={model.url} alt={model.title} onLoad={loaded} onError={fail} draggable="false" />
    )
  }

  function Data({ chart, title }) {
    const display = value => (Array.isArray(value) ? value.join(', ') : value)
    const rows = chart.scatter ? Math.max(...chart.series.map(s => s.values.length)) : chart.labels.length
    return (
      <div className="ag-visual-grid" role="region" aria-label={title} tabIndex={0}>
        <table aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{chart.unit || '#'}</th>
              {chart.series.map((s, i) => (
                <th scope="col" key={i}>
                  {s.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, row) => (
              <tr key={row}>
                <th scope="row">{chart.labels[row] ?? row + 1}</th>
                {chart.series.map((s, i) => (
                  <td key={i}>{display(s.values[row]) ?? '—'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  function Zoom({ model, close }) {
    const dialog = useRef(null),
      asset = useRef(null),
      surface = useRef(null),
      viewport = useRef(null),
      controller = useRef(null),
      closing = useRef(false)
    const [scale, setScale] = useState(1)
    function ready() {
      const node = viewport.current
      const content = asset.current
      if (!node || !surface.current || !content) return
      // The chart is re-painted at the new CSS size by its own renderer.
      // SVG is still the original image and its export is not re-encoded.
      const w = model.chart ? content.clientWidth : content.naturalWidth
      const h = model.chart ? content.clientHeight : content.naturalHeight
      if (!w || !h) return
      controller.current?.dispose()
      controller.current = bindImageViewport(node, surface.current, w, h, setScale)
    }
    function dismiss() {
      if (closing.current) return
      closing.current = true
      close()
    }
    // Let DSH capture the opener before showModal moves focus. Close the
    // native dialog while it is still mounted so it can restore focus too.
    useModalLayer(dialog, true, dismiss)
    React.useLayoutEffect(() => {
      const d = dialog.current
      d.showModal()
      return () => {
        controller.current?.dispose()
        controller.current = null
        d.close()
      }
    }, [])
    return (
      <dialog
        ref={dialog}
        className="ag-visual-zoom"
        role="dialog"
        aria-modal="true"
        aria-label={model.title}
        onCancel={event => {
          event.preventDefault()
          dismiss()
        }}
        onClick={e => {
          if (e.target === e.currentTarget) dismiss()
        }}
      >
        <div className="ag-visual-bar">
          <strong title={model.title}>{model.title}</strong>
          <button type="button" onClick={() => controller.current?.step('-')} aria-label={tr('缩小')}>
            −
          </button>
          <button
            type="button"
            onClick={() => controller.current?.step(1)}
            title={language() === 'zh' ? '原始尺寸' : 'Actual size'}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => controller.current?.step('+')}
            disabled={scale === 5}
            aria-label={tr('放大')}
          >
            +
          </button>
          <button type="button" onClick={() => controller.current?.step('fit')}>
            {tr('适应窗口')}
          </button>
          <button type="button" aria-label={tr('关闭')} onClick={dismiss}>
            <Icon name="close" />
          </button>
        </div>
        <div className="ag-visual-scroll" tabIndex={0} ref={viewport}>
          <div className="ag-visual-fit" ref={surface}>
            <Surface model={model} refTo={asset} loaded={ready} fail={dismiss} />
          </div>
        </div>
      </dialog>
    )
  }

  function Visual({ code, lang, children }) {
    const locale = useSyncExternalStore(onLanguageChange, language)
    const dark = useSyncExternalStore(onMode, darkMode)
    const place = useRef(null),
      asset = useRef(null)
    const [selected, select] = useState('view'),
      [ready, setReady] = useState(false),
      [near, request] = useState(false)
    const [zoom, expand] = useState(false),
      [issue, warning] = useState(false)
    const [state, update] = useState(null)
    const model =
      state && !state.error && state.code === code && state.dark === dark && state.locale === locale
        ? state
        : null
    const showCode = selected === 'code' || state?.error
    // Avoid a worker for every card of a long, virtualised history.
    useEffect(() => {
      const el = place.current
      const observer = new IntersectionObserver(
        entries => {
          if (entries.some(e => e.isIntersecting)) {
            request(true)
            observer.disconnect()
          }
        },
        { rootMargin: '1200px' }
      )
      observer.observe(el)
      return () => observer.disconnect()
    }, [])
    useEffect(() => {
      if (!near) return
      const lifecycle = new AbortController()
      let url
      setReady(false)
      warning(false)
      expand(false)
      const build = async () => {
        const local = { code, locale, dark }
        if (lang === 'chart') {
          const chart = chartData(code)
          update({ ...local, chart, title: chart.title || tr('数据图表') })
        } else {
          const source = lang === 'svg' ? code : await diagram(code, dark, lifecycle.signal)
          if (lifecycle.signal.aborted) return
          const vector = checkedSVG(source, lang === 'mermaid')
          url = URL.createObjectURL(vector.blob)
          update({ ...local, vector, url, title: lang === 'svg' ? tr('矢量图') : tr('关系图与流程图') })
        }
      }
      void build().catch(() => {
        if (!lifecycle.signal.aborted) update({ error: true })
      })
      return () => {
        lifecycle.abort()
        if (url) URL.revokeObjectURL(url)
      }
    }, [code, lang, dark, near, locale])
    async function download(format) {
      try {
        warning(false)
        const blob =
          format === 'svg'
            ? model.vector.blob
            : model.chart
              ? await canvasPNG(asset.current)
              : await png(asset.current, model.vector.size)
        saveVisual(blob, (model.chart ? 'AG-chart.' : 'AG-diagram.') + format)
      } catch {
        warning(true)
      }
    }
    const label = model?.title ?? (state?.error ? tr('无法预览此图，已保留源文。') : tr('正在绘图…'))
    const modes = [
      ['view', tr('图形')],
      ...(model?.chart ? [['data', tr('数据')]] : []),
      ['code', tr('源文')]
    ]
    return (
      <section
        ref={place}
        className="ag-visual"
        data-visual={lang}
        data-ready={model && ready ? 'yes' : state?.error ? 'error' : 'pending'}
      >
        <div className="ag-visual-bar">
          <strong title={label} role={state?.error ? 'status' : undefined}>
            <Icon name={lang === 'chart' ? 'plot' : 'graph'} />
            <span>{label}</span>
          </strong>
          {model &&
            modes.map(([id, title]) => (
              <button type="button" key={id} aria-pressed={selected === id} onClick={() => select(id)}>
                {title}
              </button>
            ))}
          {model && ready && selected === 'view' && (
            <span className="ag-visual-actions">
              <button
                type="button"
                title={tr('放大查看')}
                aria-label={tr('放大查看')}
                onClick={() => expand(true)}
              >
                <Icon name="expand" />
              </button>
              <button
                type="button"
                title={tr('保存为 PNG')}
                aria-label={tr('保存为 PNG')}
                onClick={() => download('png')}
              >
                PNG
              </button>
              {model.vector && (
                <button
                  type="button"
                  title={tr('保存为 SVG')}
                  aria-label={tr('保存为 SVG')}
                  onClick={() => download('svg')}
                >
                  SVG
                </button>
              )}
            </span>
          )}
        </div>
        {model && selected === 'view' && (
          <div className="ag-visual-body">
            <Surface
              model={model}
              refTo={asset}
              fail={() => update({ error: true })}
              loaded={() => setReady(true)}
            />
          </div>
        )}
        {selected === 'data' && model?.chart && <Data chart={model.chart} title={model.title} />}
        {showCode && children}
        {issue && <p role="alert">{tr('图像未保存，请重试。')}</p>}
        {model && zoom && <Zoom model={model} close={() => expand(false)} />}
      </section>
    )
  }
  function Layer(props) {
    if (props.streaming || props.code.length > 140000) return props.children
    return <Visual {...props} />
  }
  const name = 'conversation.chat.markdown.fence'
  for (const key of ['mermaid', 'chart', 'svg']) {
    ctx.slots.inject(name, () =>
      ctx.slots.register({ name, key, id: '@getag/dsh-ag-ui/visual-' + key }, Layer)
    )
  }
}
