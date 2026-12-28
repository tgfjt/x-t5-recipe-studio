<script lang="ts" module>
  const PATHS = {
    plus: "M8 3v10M3 8h10",
    minus: "M3 8h10",
    close: "M4 4l8 8M12 4l-8 8",
    star: "M8 2.200l1.800 3.800 4.100.500-3 2.900.700 4.100L8 11.500l-3.600 2 .700-4.100-3-2.900 4.100-.500z",
    starred: "M8 2.200l1.800 3.800 4.100.500-3 2.900.700 4.100L8 11.500l-3.600 2 .700-4.100-3-2.900 4.100-.500z",
    undo: "M5.500 3L2.500 6l3 3M2.500 6H10a3.500 3.500 0 0 1 0 7H6",
    redo: "M10.500 3l3 3-3 3M13.500 6H6a3.500 3.500 0 0 0 0 7h4",
    more: "M3.500 8h.01M8 8h.01M12.500 8h.01",
    expand: "M2.500 6V2.500H6M10 2.500h3.500V6M13.500 10v3.500H10M6 13.500H2.500V10",
    grid: "M2.500 3h4.200v4.200H2.500zM9.300 3h4.200v4.200H9.300zM2.500 9.300h4.200v4.200H2.500zM9.300 9.300h4.200v4.200H9.300z",
    versus: "M2.500 3.500h11v9h-11zM8 2v12",
    check: "M3.500 8.500l3 3 6-7",
    warning: "M8 2.200L14.300 13.300H1.700zM8 6.500v3.300M8 11.600h.01",
    down: "M4 6.500l4 4 4-4",
    right: "M6.500 4l4 4-4 4",
  };
  export type IconName = keyof typeof PATHS;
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
  stroke-width={name === "more" ? 2.2 : 1.3}
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d={PATHS[name]} />
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
