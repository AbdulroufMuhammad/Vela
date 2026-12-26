// What the analyst is doing, in the words of the person watching.

const STEPS: Readonly<Record<string, readonly [name: string, icon: string]>> = {
    track_record: ['Earlier calls and how they went', 'clock'],
    get_market: ['Chart and market', 'style-candles'],
    measure_market: ['Kind of market', 'style-line'],
    read_timeframes: ['Several timeframes', 'clock'],
    get_candles: ['Candles', 'style-candles'],
    market_structure: ['Market structure', 'style-line'],
    find_swings: ['Turning points', 'style-line'],
    find_levels: ['Support and resistance', 'style-line'],
    find_liquidity: ['Liquidity, gaps and order blocks', 'search'],
    volume_profile: ['Volume by price', 'style-bars'],
    find_divergences: ['Divergences', 'style-line'],
    find_patterns: ['Chart and candle patterns', 'search'],
    find_confluence: ['Where the reasons meet', 'search'],
    find_strategies: ['Which strategy fits this market', 'search'],
    test_strategy: ['Testing its own strategy', 'ai-thinking'],
    market_outlook: ['How far price may go', 'style-line'],
    plan_trade: ['Finding the best entry, stop and target', 'ai-thinking'],
    test_idea: ['Testing the trade idea', 'ai-thinking'],
    find_indicators: ['Indicators', 'search'],
    add_indicator: ['Adding an indicator', 'plus'],
    read_indicator: ['Reading an indicator', 'style-line'],
    set_indicator: ['Changing an indicator', 'gear'],
    remove_indicator: ['Removing an indicator', 'trash'],
    describe_drawing_tool: ['Drawing tool settings', 'gear'],
    draw: ['Drawing', 'pen'],
    list_drawings: ['Drawings on the chart', 'search'],
    read_drawing: ['Reading a drawing', 'search'],
    update_drawing: ['Adjusting a drawing', 'pen'],
    remove_drawings: ['Clearing drawings', 'trash'],
    search_symbols: ['Finding a market', 'search'],
    switch_market: ['Switching market', 'style-candles'],
    set_chart_style: ['Chart style', 'style-candles'],
    set_view: ['Moving the view', 'search'],
    screenshot: ['Looking at the chart', 'ai-image'],
    finish: ['Conclusion', 'ai-sparkle'],
    keep_changes: ['Keeping the changes', 'check'],
    discard_changes: ['Taking the changes back', 'trash'],
};

export interface Step {
    /** `draw`, whichever server it came from. */
    tool: string;
    title: string;
    icon: string;
}

/** `60` → `1h`, `240` → `4h`, `D` → `1D`. */
export function timeframeName(tf: string): string {
    const min = Number(tf);
    if (Number.isFinite(min) && min > 0) return min % 60 === 0 ? `${min / 60}h` : `${min}m`;
    return /^[DWM]$/i.test(tf) ? `1${tf.toUpperCase()}` : tf.toUpperCase();
}

export function stepOf(name: string, args: unknown): Step {
    const [, server, tool = name] = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name) ?? [];
    const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
    if (server && server !== 'vela') {
        const what = tool.replace(/^get_/, '').replace(/_/g, ' ');
        return { tool, title: `Twelve Data: ${what}${typeof a.symbol === 'string' ? ` · ${a.symbol}` : ''}`, icon: 'ai-globe' };
    }
    const [title, icon] = STEPS[tool] ?? [tool.replace(/_/g, ' '), 'ai-tool'];
    const detail =
        tool === 'draw' && Array.isArray(a.drawings) ? `${a.drawings.length} ${a.drawings.length === 1 ? 'object' : 'objects'}`
        : tool === 'switch_market' ? [a.symbol, a.timeframe && timeframeName(String(a.timeframe))].filter(Boolean).join(' ')
        : typeof a.timeframe === 'string' ? timeframeName(a.timeframe)
        : typeof a.type === 'string' ? a.type
        : '';
    return { tool, title: detail ? `${title} · ${detail}` : title, icon };
}
