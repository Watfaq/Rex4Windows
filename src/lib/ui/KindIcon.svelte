<script lang="ts">
  // An OS or program icon (kinds.ts): monochrome in the text color, and the
  // brand's own color only while its row is hovered or selected (a parent with
  // .active, .selected, .focused, [aria-selected=true] or :hover). Claude and
  // Codex always have their own color, also where an active tab's accent color would turn them blue:
  // Claude its orange, Codex black or white with the theme, as OpenAI's own mark is.
  import Icon from "./Icon.svelte";
  import { brands } from "./brands";
  import { brandTint, type Kind } from "./kinds";

  let { kind, size = 16, class: cls = "" }: { kind: Kind; size?: number; class?: string } = $props();
  const b = $derived(kind.brand ? brands[kind.brand] : undefined);
  const tint = $derived(kind.brand === "codex" ? "var(--meter-codex)" : b ? brandTint(b.hex) : null);
</script>

{#if b}
  <svg class="ki {cls}" class:tint={!!tint} class:always={kind.brand === "claude" || kind.brand === "codex"} style={tint ? `--brand:${tint}` : ""} width={size} height={size} viewBox="-2 -2 28 28" fill="currentColor" role="img" aria-label={kind.title} data-kind={kind.brand}>
    <title>{kind.title}</title>
    <path d={b.path} />
  </svg>
{:else}
  <span class="ki {cls}" title={kind.title} data-kind={kind.glyph}><Icon name={kind.glyph ?? "terminal"} {size} label={kind.title} /></span>
{/if}

<style>
  .ki {
    flex: none;
    display: block;
    transition: color var(--dur-fast) var(--ease-std);
  }
  .ki.tint.always {
    color: var(--brand) !important;
  }
  span.ki {
    display: inline-flex;
  }
  :global(:is(.active, .selected, .focused, [aria-selected="true"], :hover)) > .ki.tint,
  :global(:is(.active, .selected, .focused, [aria-selected="true"], :hover)) > :global(*) > .ki.tint {
    color: var(--brand);
  }
</style>
