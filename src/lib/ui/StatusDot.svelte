<script lang="ts">
  // Server/program status dot. status: connected | connecting | reconnecting | disconnected | waiting | failed | idle.
  let { status, title }: { status: string; title?: string } = $props();
  const tone = $derived(
    status === "connected" || status === "running"
      ? "ok"
      : status === "connecting" || status === "reconnecting" || status === "waiting"
        ? "warn"
        : status === "disconnected" || status === "failed"
          ? "err"
          : "off",
  );
</script>

<span class="dot {tone}" class:pulse={status === "connecting" || status === "reconnecting"} title={title ?? status}></span>

<style>
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
    background: var(--dot-off);
    transition: background var(--dur-normal) var(--ease-std);
  }
  .ok {
    background: var(--dot-ok);
  }
  .warn {
    background: var(--dot-warn);
  }
  .err {
    background: var(--dot-err);
  }
  .pulse {
    animation: rex-pulse 1.2s var(--ease-std) infinite;
  }
</style>
