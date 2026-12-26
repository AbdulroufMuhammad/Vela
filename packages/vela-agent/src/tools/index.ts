import { searchSymbols, setChartStyle, setView, switchMarket } from './chart';
import { describeDrawingTool, drawTool, listDrawings, readDrawing, removeDrawings, updateDrawing } from './drawings';
import { finish } from './finish';
import { addIndicator, findIndicators, readIndicator, removeIndicator, setIndicator } from './indicators';
import { findLevels, findSwings, getCandles, getMarket, measureMarket } from './market';
import { findConfluence, findDivergences, findLiquidity, findPatterns, marketStructure, planTrade, readTimeframes, readVolumeProfile, testIdea } from './study';
import { problems } from './schema';
import { findStrategies, marketOutlook, testStrategy } from './strategy';
import { ToolError, type AgentTool, type ToolContext } from './types';

export { finish, type Conclusion } from './finish';
export { ToolError, type AgentTool, type ToolContext } from './types';
export type { JsonSchema } from './schema';

/** Every tool the analyst has. The order is fixed: it is part of what a provider caches. */
export function analystTools(): AgentTool[] {
    return [
        getMarket,
        measureMarket,
        readTimeframes,
        getCandles,
        marketStructure,
        findLiquidity,
        readVolumeProfile,
        findDivergences,
        findPatterns,
        findConfluence,
        findStrategies,
        testStrategy,
        marketOutlook,
        planTrade,
        testIdea,
        findSwings,
        findLevels,
        findIndicators,
        addIndicator,
        readIndicator,
        setIndicator,
        removeIndicator,
        drawTool(),
        describeDrawingTool,
        listDrawings,
        readDrawing,
        updateDrawing,
        removeDrawings,
        searchSymbols,
        switchMarket,
        setChartStyle,
        setView,
        finish,
    ];
}

export type ToolOutcome = { ok: true; value: unknown } | { ok: false; error: string };

/** Run one call as the model wrote it: parse, check against the schema, run. Never rejects. */
export async function callTool(tool: AgentTool | undefined, name: string, json: string, ctx: ToolContext): Promise<ToolOutcome> {
    if (!tool) return { ok: false, error: `There is no tool "${name}".` };
    let args: unknown;
    try {
        args = json.trim() ? JSON.parse(json) : {};
    } catch {
        return { ok: false, error: `The arguments of ${name} are not valid JSON. Send the call again.` };
    }
    const wrong = problems(tool.parameters, args);
    if (wrong.length) return { ok: false, error: `${name}: ${wrong.slice(0, 8).join('; ')}.` };
    try {
        return { ok: true, value: await tool.run(withoutNulls(args), ctx) };
    } catch (err) {
        if (err instanceof ToolError) return { ok: false, error: err.message };
        return { ok: false, error: `${name} failed: ${err instanceof Error ? err.message : String(err)}` };
    }
}

/** An optional field sent as null reads as left out. */
function withoutNulls(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutNulls);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, withoutNulls(v)]));
}
