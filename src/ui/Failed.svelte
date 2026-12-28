<script lang="ts">
  import type { Failure } from "../text/ja.ts";

  let { failure }: { failure: Failure } = $props();
</script>

<h2>{failure.title}</h2>
<p>{failure.state}</p>
<p>{failure.next}</p>

<style>
  h2 {
    font-size: 15px;
  }
</style>
