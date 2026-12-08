<script lang="ts">
  import "$lib/ui/tokens.css";
  import AppChrome from "$lib/ui/AppChrome.svelte";

  let { children } = $props();
</script>

{@render children()}
<AppChrome />
