const USD_TICKS_PER_DOLLAR = 10_000_000_000;
const costEntries = [];

export function costUsdFromResponse(response) {
    const ticks = response?.usage?.cost_in_usd_ticks;
    return Number.isFinite(ticks) ? ticks / USD_TICKS_PER_DOLLAR : null;
}

export function recordApiCost(label, costUsd) {
    const validCost = Number.isFinite(costUsd) && costUsd >= 0
        ? costUsd
        : null;
    costEntries.push({ label, costUsd: validCost });
    console.log(validCost === null
        ? `${label} cost: unavailable from provider response.`
        : `${label} cost: $${validCost.toFixed(6)}.`);
}

export function printCostSummary() {
    if (costEntries.length === 0) return;
    const knownTotal = costEntries.reduce(
        (sum, entry) => sum + (entry.costUsd ?? 0),
        0
    );
    const unknownCount = costEntries.filter(
        entry => entry.costUsd === null
    ).length;
    const total = unknownCount === 0
        ? `Total generation cost: $${knownTotal.toFixed(6)}.`
        : `Known generation cost: $${knownTotal.toFixed(6)}; ` +
            `total unavailable for ${unknownCount} provider call(s).`;
    console.log(`\n${total}`);
}
