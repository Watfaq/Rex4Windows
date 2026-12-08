<script lang="ts">
  // <Icon name="add" /> — see icons.ts. Decorative unless `label` is given.
  import { icons, type IconName } from "./icons";

  let { name, size = 16, label, class: cls = "" }: { name: IconName; size?: number; label?: string; class?: string } =
    $props();
</script>

<svg
  class="icon {cls}"
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1.25"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? "img" : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : "true"}
>
  {@html icons[name]}
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
