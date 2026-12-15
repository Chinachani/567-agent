const usd = new Intl.NumberFormat(undefined, {
	style: "currency",
	currency: "USD",
	maximumFractionDigits: 8,
});

export function formatEstimatedCost(value?: number): string {
	if (value === undefined || !Number.isFinite(value) || value <= 0) return "—";
	return value < 1e-8 ? `<${usd.format(1e-8)}` : usd.format(value);
}
