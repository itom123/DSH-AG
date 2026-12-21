<template>
  <svg class="diagram" viewBox="0 0 520 440" fill="none" stroke="currentColor" aria-hidden="true">
    <defs>
      <pattern id="matrix" width="16" height="16" patternUnits="userSpaceOnUse">
        <rect x="0" y="0" width="1.4" height="1.4" fill="currentColor" stroke="none" />
      </pattern>
      <pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(28)">
        <path d="M0 0V7" stroke-width="1.4" />
      </pattern>
      <path id="sheet" d="M72 223 246 122 451 221 277 324Z" />
    </defs>
    <rect x="0" y="0" width="520" height="440" fill="url(#matrix)" stroke="none" opacity=".35" />
    <g stroke-dasharray="3 6" opacity=".65">
      <path d="M72 75V355M451 75V355M246 15V242M277 180V430" />
      <path d="M29 149 246 23 490 141M29 304 277 423 490 297" />
    </g>
    <g transform="translate(0 72)">
      <use href="#sheet" fill="var(--plate)" />
      <use href="#sheet" fill="url(#hatch)" opacity=".6" />
    </g>
    <g transform="translate(0 31)" stroke-width="1.3">
      <use href="#sheet" fill="var(--plate)" />
      <path
        v-for="k in 9"
        :key="k"
        :d="'M' + (72 + 17.4 * k) + ' ' + (223 - 10.1 * k) + 'l205 99'"
        opacity=".32"
      />
      <path
        v-for="k in 10"
        :key="k"
        :d="'M' + (72 + 18.64 * k) + ' ' + (223 + 9.18 * k) + 'l174 -102'"
        opacity=".32"
      />
    </g>
    <g transform="translate(0 -16)">
      <use href="#sheet" fill="var(--plate)" />
      <path d="m110 224 136-80 166 79-135 79Z" stroke-dasharray="3 4" />
      <path d="m110 224 167 78 64-38" stroke="var(--ag-zone-connect)" stroke-width="3" />
    </g>
    <g class="upper" transform="translate(0 -72)">
      <use href="#sheet" stroke-width="1.8" fill="var(--plate)" />
      <path d="M119 222 247 149 405 223 277 296Z" stroke-opacity=".45" />
      <path d="m155 221 92-52 42 19-92 53Z" fill="url(#hatch)" />
      <path d="m226 239 76-44m-61 51 57-33m-43 40 81-47m-66 55 58-34" stroke-width="2" />
      <path d="m350 216 21 10-27 16-21-10Z" fill="var(--ag-zone-apps)" stroke="none" />
      <path d="M246 122V83h87M72 223H28m423-2h40" stroke-dasharray="3 4" />
      <rect x="241" y="117" width="10" height="10" fill="var(--ag-zone-connect)" stroke="none" />
      <rect x="67" y="218" width="10" height="10" fill="var(--ag-zone-money)" stroke="none" />
      <rect x="446" y="216" width="10" height="10" fill="var(--ag-zone-apps)" stroke="none" />
    </g>
    <g opacity=".8"><path d="M4 18h12m-6-6v12m491-6h12m-6-6v12M4 418h12m-6-6v12m491-6h12m-6-6v12" /></g>
  </svg>
</template>
