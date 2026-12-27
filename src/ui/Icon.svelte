<script lang="ts" module>
  export type IconName = "plus" | "close" | "star" | "starred" | "undo" | "redo" | "more" | "expand";
  const PATHS: Record<IconName, string> = {
    plus: "M8 2v12M2 8h12",
    close: "M3.5 3.5l9 9M12.500 3.500l-9 9",
    star: "M8 1.800l1.900 4.100 4.500.500-3.400 3 1 4.400L8 11.500l-4 2.300 1-4.400-3.400-3 4.500-.500z",
    starred: "M8 1.800l1.900 4.100 4.500.500-3.400 3 1 4.400L8 11.500l-4 2.300 1-4.400-3.400-3 4.500-.500z",
    undo: "M5.500 2.500L2.500 5.500l3 3M2.500 5.500h7a4 4 0 0 1 0 8H5",
    redo: "M10.500 2.500l3 3-3 3M13.500 5.500h-7a4 4 0 0 0 0 8H11",
    more: "M3 8h.01M8 8h.01M13 8h.01",
    expand: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4",
  };
</script>

<script lang="ts">
  let { name }: { name: IconName } = $props();
</script>

<svg
  viewBox="0 0 16 16"
  width="16"
  height="16"
  aria-hidden="true"
  fill={name === "starred" ? "currentColor" : "none"}
  stroke="currentColor"
  stroke-width={name === "more" ? 2.6 : 1.5}
  stroke-linecap={name === "more" ? "round" : "square"}
>
  <path d={PATHS[name]} />
</svg>

<style>
  svg {
    display: block;
  }
</style>
