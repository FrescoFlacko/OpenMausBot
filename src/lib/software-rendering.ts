/** Linux without a GPU redraws every backdrop blur on the CPU, so styles.css drops the pop-ups' blur. */
export function applySoftwareRendering(): void {
  if (window.ogb?.softwareRendering === true) document.documentElement.dataset.softwareRendering = "";
}
