import {
  Chart,
  CategoryScale,
  LinearScale,
  BarController,
  LineController,
  DoughnutController,
  PieController,
  ScatterController,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Legend,
  Tooltip
} from 'chart.js'

Chart.register(
  CategoryScale,
  LinearScale,
  BarController,
  LineController,
  DoughnutController,
  PieController,
  ScatterController,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Legend,
  Tooltip
)

const colors = [
  ['#087b70', '#3c61ab', '#b55c18', '#80539b', '#337491', '#ae4b59', '#6c7739', '#52575b'],
  ['#67d4c2', '#91aeff', '#ffb16a', '#d2a5ed', '#79c5e5', '#f498a7', '#c1d579', '#d1d8dc']
]
const font = { family: '"JetBrains Mono", "Noto Sans SC", system-ui, sans-serif', size: 12 }
export function paintChart(canvas, model, dark = false) {
  const { type, series, labels, circular, unit, scatter } = model
  const palette = colors[Number(dark)]
  const horizontal = type === 'horizontalBar'
  const data = series.map(({ values, name }, i) => {
    const color = palette[i]
    return {
      label: name,
      data: scatter ? values.map(([x, y]) => ({ x, y })) : values,
      borderColor: circular ? (dark ? '#18191b' : '#fff') : color,
      backgroundColor: circular ? values.map((_, j) => palette[j % 8] + (j >= 8 ? 'a3' : '')) : color,
      borderWidth: type === 'line' ? 2 : circular ? 1 : 0,
      maxBarThickness: 64,
      pointRadius: values.length > 70 ? 1 : 3,
      pointHitRadius: 6,
      pointHoverRadius: 5
    }
  })
  const ink = dark ? '#e9eeed' : '#292d2e'
  const grid = dark ? '#3b3f41' : '#e1e6e7'
  const axis = primary => ({
    grid: { color: primary ? grid : 'transparent' },
    border: { display: false },
    ticks: { font, color: ink, maxRotation: 0, maxTicksLimit: 12, autoSkip: true, padding: 8 },
    ...(primary ? { beginAtZero: !scatter, title: { display: !!unit, text: unit, font, color: ink } } : {})
  })
  const chart = new Chart(canvas, {
    type: horizontal ? 'bar' : type,
    data: { labels, datasets: data },
    options: {
      animation: false,
      maintainAspectRatio: false,
      responsive: true,
      devicePixelRatio: 2,
      indexAxis: horizontal ? 'y' : 'x',
      layout: { padding: { top: 14, right: 19, bottom: 10, left: 14 } },
      plugins: {
        tooltip: {
          enabled: true,
          cornerRadius: 0,
          titleFont: font,
          bodyFont: font,
          padding: 10,
          displayColors: true
        },
        legend: {
          display: circular || data.length > 1,
          position: 'bottom',
          labels: { color: ink, boxWidth: 11, boxHeight: 11, font, padding: 16 }
        }
      },
      ...(!circular ? { scales: { x: axis(horizontal || scatter), y: axis(!horizontal) } } : {})
    },
    plugins: [
      {
        id: 'ag-paper',
        beforeDraw(c) {
          c.ctx.save()
          c.ctx.fillStyle = dark ? '#18191b' : '#ffffff'
          c.ctx.fillRect(0, 0, c.width, c.height)
          c.ctx.restore()
        }
      }
    ]
  })
  return () => chart.destroy()
}
