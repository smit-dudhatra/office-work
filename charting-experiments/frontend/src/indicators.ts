import type { VelaWorkspaceOptions } from '@luxalgo/vela/workspace';

/**
 * Pine Script® indicators offered in the workspace's Indicators picker. `enabled: false`
 * keeps them off until toggled. Vela's 70+ native indicators (RSI, MACD, VWAP, SuperTrend …)
 * are always available and need no script.
 *
 * Pine runs through @luxalgo/vela-pinets (AGPL-3.0) in a Web Worker.
 */
export const PINE_INDICATORS = [
    {
        name: 'EMA cross 9/21',
        enabled: false,
        script: `//@version=6
indicator("EMA cross 9/21", overlay=true)
fastLen = input.int(9, "Fast EMA", minval=1)
slowLen = input.int(21, "Slow EMA", minval=1)
fast = ta.ema(close, fastLen)
slow = ta.ema(close, slowLen)
plot(fast, "Fast", color.teal, 2)
plot(slow, "Slow", color.orange, 2)
bull = ta.crossover(fast, slow)
bear = ta.crossunder(fast, slow)
plotshape(bull, "Bullish cross", shape.triangleup, location.belowbar, color.teal, size=size.small)
plotshape(bear, "Bearish cross", shape.triangledown, location.abovebar, color.red, size=size.small)
alertcondition(bull, "Bullish EMA cross", "Fast EMA crossed above slow EMA")
alertcondition(bear, "Bearish EMA cross", "Fast EMA crossed below slow EMA")`,
    },
    {
        name: 'Previous day high / low',
        enabled: false,
        script: `//@version=6
indicator("Previous day high / low", overlay=true)
pdh = request.security(syminfo.tickerid, "D", high[1], lookahead=barmerge.lookahead_on)
pdl = request.security(syminfo.tickerid, "D", low[1], lookahead=barmerge.lookahead_on)
plot(pdh, "PDH", color.green, 1, plot.style_linebr)
plot(pdl, "PDL", color.red, 1, plot.style_linebr)
alertcondition(ta.crossover(close, pdh), "Break above PDH", "Price broke the previous day high")
alertcondition(ta.crossunder(close, pdl), "Break below PDL", "Price broke the previous day low")`,
    },
] satisfies NonNullable<VelaWorkspaceOptions['indicators']>;
