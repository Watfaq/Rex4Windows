<script lang="ts">
  // A small area sparkline. Values are drawn against `max` (or their own max).
  type Props = { values: number[]; max?: number; color?: string; width?: number; height?: number; slots?: number; bars?: boolean; fill?: boolean };
  // fill: stretch to the container's width (strokes keep their width).
  let { values, max, color = "var(--accent)", width = 120, height = 28, slots, bars = false, fill = false }: Props = $props();
  const id = `sp${Math.random().toString(36).slice(2, 8)}`;
  const n = $derived(Math.max(slots ?? values.length, 2));
  const top = $derived(max ?? Math.max(...values, 1e-9));
  const pts = $derived(
    values.map((v, i) => {
      const x = ((i + (n - values.length)) / (n - 1)) * width;
      const y = height - 1 - (Math.min(v, top) / top) * (height - 3);
      return [x, y] as const;
    }),
  );
  const line = $derived(pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(""));
  const area = $derived(pts.length ? `${line}L${pts[pts.length - 1][0].toFixed(1)},${height}L${pts[0][0].toFixed(1)},${height}Z` : "");
  const bw = $derived(width / n);
</script>

<svg class="spark" class:fill viewBox="0 0 {width} {height}" width={fill ? undefined : width} {height} preserveAspectRatio={fill ? "none" : undefined} aria-hidden="true">
  <defs>
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color={color} stop-opacity="0.32" />
      <stop offset="1" stop-color={color} stop-opacity="0.02" />
    </linearGradient>
  </defs>
  <line x1="0" x2={width} y1={height - 0.5} y2={height - 0.5} class="base" vector-effect="non-scaling-stroke" />
  {#if bars}
    {#each values as v, i (i)}
      {@const h = top > 0 ? Math.max(v > 0 ? 1.5 : 0, (Math.min(v, top) / top) * (height - 2)) : 0}
      <rect x={(i + (n - values.length)) * bw + 1} y={height - h} width={Math.max(bw - 2, 1)} height={h} rx="1" fill={color} opacity={0.35 + 0.65 * (i / Math.max(values.length - 1, 1))} />
    {/each}
  {:else if pts.length > 1}
    <path d={area} fill="url(#{id})" />
    <path d={line} fill="none" stroke={color} stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    {#if !fill}<circle cx={pts[pts.length - 1][0] - 1.5} cy={pts[pts.length - 1][1]} r="2" fill={color} />{/if}
  {/if}
</svg>

<style>
  .spark {
    display: block;
    overflow: visible;
  }
  .spark.fill {
    width: 100%;
  }
  .base {
    stroke: var(--stroke-divider);
    stroke-width: 1;
  }
</style>
