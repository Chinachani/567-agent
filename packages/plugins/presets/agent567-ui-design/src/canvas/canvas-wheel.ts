// React delegates wheel to the app root. The canvas's native listener runs
// first, so panel scrolling must be recognized before preventing the default.
export function bindCanvasWheel(container: HTMLElement, applyWheel: (event: WheelEvent) => void): () => void {
	const onWheel = (event: WheelEvent) => {
		if (event.defaultPrevented) return;
		const panel = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-vetd-wheel]") : null;
		if (panel && container.contains(panel)) {
			if (event.ctrlKey || event.metaKey) {
				event.preventDefault();
			} else if (panel.dataset.vetdWheel === "horizontal" && !event.deltaX && !event.shiftKey) {
				const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panel.clientWidth : 1;
				panel.scrollLeft += event.deltaY * unit;
				event.preventDefault();
			}
			return;
		}
		event.preventDefault();
		applyWheel(event);
	};
	container.addEventListener("wheel", onWheel, { passive: false });
	return () => container.removeEventListener("wheel", onWheel);
}
