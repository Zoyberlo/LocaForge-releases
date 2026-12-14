<script>
  // A game's small artwork: its Steam icon, else tinted initials (library rows, the editor's rail and header).
  export let appid = "";
  export let name = "";
  export let size = 34;
  export let showIcon = true;

  const TINTS = ["#2B3A55", "#3A2B4F", "#2B4A44", "#4A3A2B", "#4A2B37", "#2F3F2B", "#2B414A", "#463D27"];
  let failed = false;
  $: if (appid) failed = false;
  function initials(n, one) {
    const w = String(n || "?").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
    return ((w[0]?.[0] || "?") + (one ? "" : w[1]?.[0] || w[0]?.[1] || "")).toUpperCase();
  }
  $: small = size < 24;           // the library's one-line rows: one letter that can still be read
  const tint = (n) => TINTS[[...String(n)].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % TINTS.length];
</script>

{#if showIcon && appid && !failed}
  <img class="ava" style:width="{size}px" style:height="{size}px" src={`/api/icon?appid=${encodeURIComponent(appid)}`}
    loading="lazy" alt="" on:error={() => (failed = true)} />
{:else}
  <span class="ava ini" style:width="{size}px" style:height="{size}px" style:font-size="{small ? 10 : Math.round(size * 0.33)}px"
    style:background={tint(name)} aria-hidden="true">{initials(name, small)}</span>
{/if}

<style>
  .ava { flex: 0 0 auto; border-radius: var(--r-sm); object-fit: cover; background: var(--card); }
  .ini { display: grid; place-items: center; color: #dce2ec; font-family: var(--font-display); font-weight: 600; }
</style>
