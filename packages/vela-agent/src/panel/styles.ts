import { css, defineStyles } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';

export const injectPanelStyles = defineStyles(
    'vela-agent-panel',
    css`
        [data-slot='analyst']:not([hidden]) {
            display: flex;
            flex-direction: column;
            height: 100%;
            min-height: 0;
            font-size: ${t.fontSize.md};
            line-height: 1.5;
        }
        [data-slot='analyst'] [data-slot='ai-conversation'] {
            flex: 1;
            min-height: 0;
        }
        [data-slot='analyst-foot'] {
            display: grid;
            gap: 8px;
            padding: 8px 12px 12px;
        }
        [data-slot='analyst-record'] {
            display: flex;
            flex-direction: column;
            gap: 12px;
            height: 100%;
            padding: 12px;
            overflow-y: auto;
            font-size: ${t.fontSize.md};
            line-height: 1.5;
        }
        [data-analyst-on] {
            background: ${t.hover.strong};
        }
        [data-slot='analyst-calls'] {
            display: grid;
            gap: 12px;
        }
        [data-slot='analyst-figures'] {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 8px;
            margin: 0 0 8px;
        }
        [data-slot='analyst-figures'] dt,
        [data-slot='analyst-figures'] dd {
            margin: 0;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-figures'] dd[data-tone] {
            color: ${t.fg.bright};
            font-size: 20px;
            line-height: 1.4;
            font-variant-numeric: tabular-nums;
        }
        [data-slot='analyst-figures'] dd[data-tone='up'],
        [data-slot='analyst-calls'] [data-state='right'] {
            color: ${t.up};
        }
        [data-slot='analyst-figures'] dd[data-tone='down'],
        [data-slot='analyst-calls'] [data-state='wrong'] {
            color: ${t.down};
        }
        [data-slot='analyst-makers'] {
            display: grid;
            grid-template-columns: 1fr auto auto;
            gap: 2px 16px;
            color: ${t.fg.muted};
            font-variant-numeric: tabular-nums;
        }
        [data-slot='analyst-makers'] > :nth-child(3n + 1) {
            color: ${t.fg.bright};
        }
        [data-slot='analyst-calls'] details p {
            margin: 6px 0 0;
        }
        [data-slot='analyst-calls'] summary {
            cursor: pointer;
        }
        [data-slot='analyst-calls'] ul {
            margin: 0 -8px;
            padding: 0;
            list-style: none;
        }
        [data-slot='analyst-calls'] li {
            border-top: 1px solid ${t.border};
        }
        [data-slot='analyst-calls'] li > button {
            all: unset;
            box-sizing: border-box;
            display: grid;
            gap: 2px;
            width: 100%;
            padding: 8px;
            cursor: pointer;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-calls'] li > button:hover {
            background: ${t.hover};
        }
        [data-slot='analyst-calls'] li > button:focus-visible {
            box-shadow: inset 0 0 0 2px ${t.focus};
        }
        [data-slot='analyst-calls'] li > button > :first-child {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: ${t.fontSize.md};
        }
        [data-slot='analyst-calls'] li b {
            flex: 1;
            color: ${t.fg.bright};
            font-weight: 500;
        }
        [data-slot='analyst-feed'] {
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-feed'][data-on] {
            color: ${t.up};
        }
        [data-slot='analyst-steps'] > button {
            all: unset;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            cursor: pointer;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-steps'] > button:hover {
            color: ${t.fg.bright};
        }
        [data-slot='analyst-steps'] > button:focus-visible {
            border-radius: ${t.radius.sm};
            box-shadow: 0 0 0 2px ${t.focus};
        }
        [data-slot='analyst-steps'] > button .vela-icon {
            width: 12px;
            height: 12px;
            transition: transform ${t.dur.fast} ease;
        }
        [data-slot='analyst-steps'][data-state='open'] > button .vela-icon {
            transform: rotate(180deg);
        }
        [data-slot='analyst-steps'] > div:not([hidden]) {
            display: grid;
            gap: 2px;
            padding-top: 6px;
        }
        [data-slot='analyst-steps'] [data-slot='ai-tool'] {
            border: 0;
            background: none;
        }
        [data-slot='analyst-steps'] [data-slot='ai-tool-trigger'] {
            min-height: 0;
            padding: 3px 0;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.md};
        }
        [data-slot='analyst-steps'] [data-slot='ai-tool']:not([data-status='error']) [data-slot='ai-tool-status'] {
            display: none;
        }
        [data-slot='analyst-shot'] {
            display: block;
            width: 100%;
            border-radius: ${t.radius.sm};
        }
        [data-slot='analyst-note'] {
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-note'] code {
            font-size: inherit;
            color: ${t.fg.bright};
        }
        [data-slot='analyst-note'][data-bad] {
            padding: 8px 10px;
            border: 1px solid ${t.danger};
            border-radius: ${t.radius.md};
            color: ${t.fg};
        }
        [data-slot='analyst-changes']:not([hidden]) {
            display: flex;
            align-items: center;
            gap: 6px;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-changes'] > span {
            flex: 1;
        }
        [data-slot='analyst-card'] {
            display: grid;
            gap: 10px;
            padding: 12px;
            border: 1px solid ${t.border.strong};
            border-radius: ${t.radius.lg};
            background: ${t.surface.elev};
        }
        [data-slot='analyst-card'] header {
            display: flex;
            align-items: center;
            gap: 8px;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-card'] header > :last-child {
            margin-inline-start: auto;
        }
        [data-slot='analyst-card'] p {
            margin: 0;
            color: ${t.fg.bright};
        }
        [data-slot='analyst-card'] h4 {
            margin: 0 0 4px;
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
            font-weight: 500;
        }
        [data-slot='analyst-meter'] {
            height: 4px;
            border-radius: 2px;
            background: ${t.hover.strong};
            overflow: hidden;
        }
        [data-slot='analyst-meter'] > i {
            display: block;
            height: 100%;
            background: ${t.fg.muted};
        }
        [data-slot='analyst-card'][data-bias='bullish'] [data-slot='analyst-meter'] > i {
            background: ${t.up};
        }
        [data-slot='analyst-card'][data-bias='bearish'] [data-slot='analyst-meter'] > i {
            background: ${t.down};
        }
        [data-slot='analyst-levels'] {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 3px 12px;
            margin: 0;
        }
        [data-slot='analyst-levels'] dt {
            font-variant-numeric: tabular-nums;
            text-align: end;
            color: ${t.fg.bright};
        }
        [data-slot='analyst-levels'] dt[data-role='support'] {
            color: ${t.up};
        }
        [data-slot='analyst-levels'] dt[data-role='resistance'] {
            color: ${t.down};
        }
        [data-slot='analyst-levels'] dd {
            margin: 0;
            color: ${t.fg.muted};
            overflow-wrap: anywhere;
        }
        [data-slot='analyst-idea'] {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 6px;
            margin: 0 0 6px;
        }
        [data-slot='analyst-idea'] dt {
            color: ${t.fg.muted};
            font-size: ${t.fontSize.sm};
        }
        [data-slot='analyst-idea'] dd {
            margin: 0;
            color: ${t.fg.bright};
            font-variant-numeric: tabular-nums;
        }
    `,
);
