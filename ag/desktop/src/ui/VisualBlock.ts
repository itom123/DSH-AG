import { tr } from '../i18n.ts'
import { defineComponent, h, ref, type PropType } from 'vue'
import { bars, nodeHeight, nodeWidth, type Chart, type Diagram, type Visual } from '../visuals.ts'

function chartView(source: Chart, selected: number, choose: (index: number) => void) {
  const series = source.series[selected] ?? source.series[0]
  const { zero, items } = bars(series.rows)
  return h('div', { class: 'chart-view' }, [
    h('div', { class: 'row spread chart-heading' }, [
      h('b', source.category),
      source.series.length === 1
        ? h('span', series.title)
        : h(
            'select',
            {
              'aria-label': tr('图表数值列'),
              value: String(source.series.indexOf(series)),
              onChange: (event: Event) => choose((event.target as HTMLSelectElement).selectedIndex)
            },
            source.series.map((s, i) => h('option', { value: String(i) }, s.title))
          )
    ]),
    h(
      'ul',
      { 'aria-label': series.title },
      items.map(row =>
        h('li', [
          h('div', { class: 'row spread' }, [h('span', row.label), h('strong', row.display)]),
          h('div', { class: 'bar-track', 'aria-hidden': 'true' }, [
            h('div', { class: 'bar-fill', style: { left: row.left + '%', width: row.width + '%' } }),
            h('i', { style: { left: zero + '%' } })
          ])
        ])
      )
    )
  ])
}

function diagramView(d: Diagram) {
  // Geometry and SVG commands come from the fixed layout alone. No marker
  // references, links, foreignObject or user-controlled element attributes.
  const arrows = d.links.map(({ from, to }) => {
    const x = from.x + (d.across ? nodeWidth : nodeWidth / 2)
    const y = from.y + (d.across ? nodeHeight / 2 : nodeHeight)
    const right = to.x + (d.across ? 0 : nodeWidth / 2)
    const bottom = to.y + (d.across ? nodeHeight / 2 : 0)
    const bend = d.across ? [x + 28, y, right - 28, bottom] : [x, y + 24, right, bottom - 24]
    const arrow = d.across ? 'm-7,-4 l7,4 -7,4' : 'm-4,-7 l4,7 4,-7'
    return h('path', {
      d: 'M' + x + ',' + y + ' C' + bend.join(' ') + ' ' + right + ' ' + bottom + ' ' + arrow
    })
  })
  return h(
    'div',
    {
      class: 'diagram-view',
      tabindex: 0,
      role: 'img',
      'aria-label': d.links.map(({ from, to }) => from.label + ' → ' + to.label).join('，')
    },
    [
      h('div', { class: 'diagram-canvas', style: { width: d.width + 'px', height: d.height + 'px' } }, [
        h(
          'svg',
          {
            width: d.width,
            height: d.height,
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'aria-hidden': 'true'
          },
          arrows
        ),
        ...d.nodes.map(node =>
          h(
            'div',
            {
              class: 'diagram-step',
              style: {
                left: node.x + 'px',
                top: node.y + 'px',
                width: nodeWidth + 'px',
                height: nodeHeight + 'px'
              }
            },
            node.label
          )
        )
      ])
    ]
  )
}

export default defineComponent({
  name: 'VisualBlock',
  props: { source: { type: Object as PropType<Visual>, required: true } },
  setup(props, { slots }) {
    const visual = ref(props.source.kind === 'diagram')
    const selected = ref(0)
    function mode(view: boolean, label: string) {
      return h(
        'button',
        {
          type: 'button',
          'aria-pressed': visual.value === view,
          onClick: () => {
            visual.value = view
          }
        },
        label
      )
    }
    return () => {
      const data = props.source
      const table = data.kind === 'chart'
      return h('div', { class: 'visual-block' }, [
        h('div', { class: 'row visual-toolbar', role: 'group', 'aria-label': tr('切换显示方式') }, [
          mode(false, table ? tr('表格') : tr('源码')),
          mode(true, table ? tr('图表') : tr('流程图'))
        ]),
        visual.value
          ? table
            ? chartView(data, selected.value, i => {
                selected.value = i
              })
            : diagramView(data)
          : slots.default?.()
      ])
    }
  }
})
