import { css, defineStyles } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';

export const injectPanelStyles = defineStyles(
    'vela-agent-panel',
    css`
        [data-slot='analyst'] {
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
