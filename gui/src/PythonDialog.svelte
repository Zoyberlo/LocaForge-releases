<script>
  // "Python is needed" (roadmap F1): opened by askPython() (lib/python.js) when an action hit a Unity tool and there is no
  // Python with UnityPy. PythonSetup inside; once Python is ready the dialog closes with true and the action goes on by
  // itself. Hidden while installing = the install goes on in the background (the top-bar pill), the action is not repeated.
  // The same dialog asks for Cpp2IL (roadmap U2, askCpp2il()) when a Unity 6000.3+ IL2CPP game's text is found:
  // Cpp2ilSetup inside; closing it = the extraction goes on without (false).
  import { pythonAsk, closePython } from "./lib/python.js";
  import { t } from "./lib/i18n.js";
  import PythonSetup from "./PythonSetup.svelte";
  import Cpp2ilSetup from "./Cpp2ilSetup.svelte";

  let busy = false;
  $: c2 = $pythonAsk?.tool === "cpp2il";
  function onKey(e) { if ($pythonAsk && e.key === "Escape") closePython(false); }
</script>

<svelte:window on:keydown={onKey} />

{#if $pythonAsk}
  <div class="modal-back" on:click|self={() => closePython(false)} role="presentation">
    <div class="modal pyd" role="dialog" aria-modal="true" aria-labelledby="pyd-h">
      <div class="modal-h" id="pyd-h">{$t(c2 ? "c2.askTitle" : "py.askTitle")}</div>
      <div class="modal-body">
        <p>{$t(c2 ? "c2.askText" : "py.askText")}</p>
        {#if c2}<Cpp2ilSetup bind:busy on:ready={() => closePython(true)} />
        {:else}<PythonSetup bind:busy on:ready={() => closePython(true)} />{/if}
      </div>
      <div class="modal-actions">
        <button class="btn-ghost" on:click={() => closePython(false)}>{$t(c2 ? (busy ? "c2.background" : "c2.without") : busy ? "py.background" : "modal.cancel")}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .pyd { width: min(520px, calc(90vw / var(--z))); border-top: 3px solid var(--info); }
  .pyd .modal-body { white-space: normal; display: flex; flex-direction: column; gap: 12px; }
  .pyd p { margin: 0; line-height: 1.5; }
</style>
