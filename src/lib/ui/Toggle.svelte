<script lang="ts">
  // Windows 11 toggle switch.
  let { checked = $bindable(false), label, onchange }: { checked?: boolean; label: string; onchange?: (v: boolean) => void } =
    $props();
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={label}
  class="toggle"
  class:on={checked}
  onclick={() => {
    checked = !checked;
    onchange?.(checked);
  }}
>
  <span class="knob"></span>
</button>

<style>
  .toggle {
    position: relative;
    flex: none;
    width: 40px;
    height: 20px;
    padding: 0;
    border-radius: var(--r-full);
    border: 1px solid var(--text-2);
    background: var(--fill-control);
    cursor: default;
    transition:
      background var(--dur-normal) var(--ease-std),
      border-color var(--dur-normal) var(--ease-std);
  }
  .toggle:hover {
    background: var(--fill-control-hover);
  }
  .knob {
    position: absolute;
    top: 50%;
    left: 4px;
    width: 12px;
    height: 12px;
    margin-top: -6px;
    border-radius: 50%;
    background: var(--text-2);
    transition:
      left var(--dur-normal) var(--ease-out),
      width var(--dur-fast) var(--ease-std),
      background var(--dur-normal) var(--ease-std);
  }
  .toggle:hover .knob {
    width: 14px;
    height: 14px;
    margin-top: -7px;
    left: 3px;
  }
  .on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .on:hover {
    background: var(--accent-hover);
  }
  .on .knob,
  .on:hover .knob {
    left: calc(100% - 16px);
    background: var(--on-accent);
  }
  .on:hover .knob {
    left: calc(100% - 17px);
  }
</style>
