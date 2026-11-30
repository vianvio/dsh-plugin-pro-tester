import { COLORS, THEME_STYLE, tint } from './theme.js';

/** Scoped to the plugin; the surrounding DSH UI keeps its own styles. */
// DSH's active viewArea defaults to flex: 1 0 auto / min-height: auto so chat can grow.
// Only our mounted conversation view opts out; slot anchors themselves stay display: contents.
export const WORKSPACE_STYLE = `${THEME_STYLE}
[data-conversation-scroll]:has([data-pro-tester-view]){overflow:hidden;scrollbar-gutter:auto}
[data-conversation-scroll]>[data-slot="conversation.session"]>:has([data-pro-tester-view]){flex:1 1 0!important;min-height:0!important;overflow:hidden}
.pt-app{container-type:inline-size;height:100%;min-height:0;background:${COLORS.background};color:${COLORS.color};font:13px/1.6 var(--dsw-font-family,system-ui,sans-serif);accent-color:${COLORS.accent};color-scheme:inherit}
.pt-app *{box-sizing:border-box}
.pt-app button,.pt-app input,.pt-app textarea{font-family:inherit}
.pt-app button{transition:background .15s,border-color .15s,color .15s;touch-action:manipulation}
.pt-app button:not(:disabled):hover{filter:brightness(1.12)}
.pt-app button:disabled{cursor:not-allowed!important;opacity:.45}
.pt-app :is(button,input,textarea,summary):focus-visible{outline:2px solid ${COLORS.accent};outline-offset:3px}
.pt-app input[type=checkbox]{width:15px;height:15px;flex-shrink:0}
.pt-app code,.pt-app pre{font-family:var(--ds-font-family-code,ui-monospace,monospace);overflow-wrap:anywhere}
.pt-nav{display:flex;gap:5px;flex-wrap:wrap}
.pt-nav-button{display:flex;align-items:center;gap:8px;border:1px solid transparent;background:transparent;color:${COLORS.muted};padding:7px 12px;border-radius:7px;font-size:12px;text-align:left;cursor:pointer}
.pt-nav-button[aria-pressed=true]{background:${tint(COLORS.accent, 7)};border-color:${tint(COLORS.accent, 15)};color:${COLORS.accent}}
.pt-embedded{display:flex;flex-direction:column;flex:1 1 0;overflow:hidden}
.pt-main{flex:1;min-width:0;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:${COLORS.border} transparent}
.pt-topbar{display:flex;align-items:center;justify-content:space-between;flex-shrink:0;flex-wrap:wrap;gap:10px 16px;padding:11px 24px;border-bottom:1px solid ${COLORS.border}}
.pt-topbar-left{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.pt-brand{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:${COLORS.color}}
.pt-baseline-drawer{padding:16px 18px;margin-bottom:18px}
.pt-preset-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.pt-input{display:block;width:100%;padding:9px 12px;border:1px solid ${COLORS.border};border-radius:8px;background:${COLORS.code};color:${COLORS.color};font-size:12px}
.pt-input::placeholder{color:${COLORS.muted}}
.pt-connection{display:flex;align-items:center;gap:7px;color:${COLORS.muted};font-size:10px;min-width:0}
.pt-dot{height:6px;width:6px;border-radius:50%;background:${COLORS.accent};flex-shrink:0;box-shadow:0 0 0 3px ${tint(COLORS.accent, 5)}}
.pt-content{max-width:1440px;margin:0 auto;padding:22px 24px 28px}
.pt-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin-bottom:20px}
.pt-run-status{font-size:10px;color:${COLORS.muted};margin-bottom:6px}
.pt-eyebrow{font-size:10px;letter-spacing:2px;color:${COLORS.accent};font-weight:600;margin-bottom:9px}
.pt-app h1{font-size:20px;letter-spacing:-.3px;font-weight:600;line-height:1.4;margin:0;color:${COLORS.color}}
.pt-subtitle{color:${COLORS.muted};font-size:12px;margin:6px 0 0;line-height:1.8;overflow-wrap:anywhere}
.pt-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pt-app .pt-button{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid ${COLORS.border};border-radius:7px;padding:8px 12px;background:${COLORS.surface};color:${COLORS.color};font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;line-height:1.5}
.pt-app .pt-button-primary{background:${COLORS.primary};color:${COLORS.onPrimary};border-color:${COLORS.primary};font-weight:650}
.pt-app .pt-button-quiet{background:transparent;color:${COLORS.muted};border-color:${COLORS.border}}
.pt-alert{padding:12px 15px;border:1px solid ${tint(COLORS.bad, 25)};border-radius:9px;color:${COLORS.bad};background:${tint(COLORS.bad, 4)};margin-bottom:18px;font-size:12px;overflow-wrap:anywhere}
.pt-report-note{padding:10px 14px;margin-bottom:18px;color:${COLORS.accent};background:${tint(COLORS.accent, 4)};border:1px solid ${tint(COLORS.accent, 20)};border-radius:8px;overflow-wrap:anywhere;font-size:11px}
.pt-alert-warning{color:${COLORS.warn};border-color:${tint(COLORS.warn, 25)};background:${tint(COLORS.warn, 4)}}
.pt-setup-content{height:100%;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.pt-setup-content>.pt-alert{flex-shrink:0;max-height:25%;overflow:auto}
.pt-wizard{display:flex;flex-direction:column;gap:12px;flex:1;min-height:0;margin:0}
.pt-wizard-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}
.pt-wizard-heading>span{font-size:10px;color:${COLORS.muted}}
.pt-setup-steps{display:flex;align-items:center;gap:12px;padding:7px 12px;border:1px solid ${COLORS.border};background:${COLORS.code};border-radius:9px;flex-shrink:0}
.pt-setup-steps>svg{color:${COLORS.muted}}
.pt-setup-steps button{display:flex;align-items:center;gap:10px;background:transparent;border:0;color:${COLORS.muted};font-size:12px;padding:4px 8px;cursor:pointer}
.pt-setup-steps button[aria-current=step]{color:${COLORS.accent}}
.pt-setup-steps button[aria-current=step] .pt-step-number{color:${COLORS.onPrimary};border-color:${COLORS.primary};background:${COLORS.primary}}
.pt-setup-steps button[data-complete=true] .pt-step-number{color:${COLORS.accent};border-color:${tint(COLORS.accent, 30)}}
.pt-wizard-panel{display:flex;flex-direction:column;flex:1;min-height:0}
.pt-wizard-body{padding:12px 16px;overflow:auto;min-height:0;flex:1;scrollbar-width:thin;scrollbar-color:${COLORS.border} transparent}
.pt-wizard-body:focus{outline:none}
.pt-step-intro{color:${COLORS.muted};font-size:11px;line-height:1.8;margin:0 0 14px}
.pt-wizard-footer{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:12px 16px;border:1px solid ${tint(COLORS.accent, 24)};background:${tint(COLORS.accent, 5)};border-radius:9px;flex-shrink:0}
.pt-wizard-feedback{min-width:0}
.pt-wizard-feedback strong{display:block;font-size:12px;font-weight:500;color:${COLORS.color};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt-wizard-footer .pt-note{margin:3px 0 0;font-size:10px}
.pt-wizard-actions{display:flex;gap:8px;flex-shrink:0}
.pt-wizard-actions .pt-button{min-height:36px;padding:9px 16px}
.pt-scope-review{display:flex;align-items:center;gap:10px;padding:8px 10px;background:${tint(COLORS.accent, 4)};border:1px solid ${tint(COLORS.accent, 15)};border-radius:6px;margin-bottom:10px;color:${COLORS.color};font-size:11px}
.pt-scope-review>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt-scope-review button{color:${COLORS.accent};background:transparent;border:0;font-size:10px;cursor:pointer;padding:0;flex-shrink:0}
.pt-direction-picker-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}
.pt-run-summary{display:flex;align-items:center;flex-wrap:wrap;gap:12px;color:${COLORS.muted};font-size:11px;margin:-4px 0 12px}
.pt-summary-action{display:inline-flex;align-items:center;gap:5px;background:${tint(COLORS.accent, 5)};border:1px solid ${tint(COLORS.accent, 20)};border-radius:5px;padding:3px 8px;color:${COLORS.accent};font-size:11px;cursor:pointer}
.pt-coverage-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
.pt-coverage-header h2{margin:0;font-size:13px;font-weight:500}
.pt-coverage-header h2 span{font-size:10px;color:${COLORS.muted};margin-left:8px;font-weight:400}
.pt-coverage-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
.pt-coverage-group-box{border:1px solid ${COLORS.border};background:${COLORS.surface};padding:12px;border-radius:9px;min-width:0}
.pt-direction-row:last-child{border-bottom:0;padding-bottom:0}
.pt-box{border:1px solid ${COLORS.border};border-radius:12px;background:${COLORS.surface};min-width:0;overflow:hidden}
.pt-step-number{display:grid;place-items:center;width:26px;height:26px;border:1px solid ${COLORS.border};border-radius:7px;color:${COLORS.muted};font:11px 'SFMono-Regular',Consolas,monospace;flex-shrink:0}
.pt-mode-switch{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:4px;gap:4px;background:${COLORS.code};border:1px solid ${COLORS.border};border-radius:9px;margin-bottom:18px}
.pt-mode-switch button{display:flex;align-items:center;justify-content:center;gap:8px;border:1px solid transparent;border-radius:6px;padding:9px 6px;color:${COLORS.muted};background:transparent;font-size:11px;cursor:pointer}
.pt-mode-switch button[aria-pressed=true]{background:${COLORS.elevated};border-color:${COLORS.border};color:${COLORS.accent};box-shadow:0 2px 5px ${tint(COLORS.color, 6)}}
.pt-field-label{display:block;font-size:12px;color:${COLORS.color};margin-bottom:10px}
.pt-description{display:block;resize:vertical;width:100%;min-height:168px;padding:14px;border:1px solid ${COLORS.border};border-radius:8px;background:${COLORS.code};color:${COLORS.color};font-size:12px;line-height:1.9}
.pt-description::placeholder{color:${COLORS.muted}}
.pt-note{color:${COLORS.muted};font-size:11px;line-height:1.8;margin:10px 0 0}
.pt-direction-intro{font-size:10px;color:${COLORS.muted};margin:0 0 10px;line-height:1.8}
.pt-direction-group{padding:10px;border:1px solid ${COLORS.border};border-radius:8px;background:${COLORS.code}}
.pt-direction-group-title{font-size:10px;color:${COLORS.muted};margin-bottom:7px;display:flex;justify-content:space-between}
.pt-direction-options{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.pt-direction-option{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid ${COLORS.border};border-radius:7px;color:${COLORS.muted};font-size:11px;cursor:pointer;background:${COLORS.surface};line-height:1.5}
.pt-direction-option[data-checked=true]{border-color:${tint(COLORS.accent, 18)};background:${tint(COLORS.accent, 3)};color:${COLORS.color}}
.pt-direction-option:hover{border-color:${COLORS.accent}}
.pt-direction-option input{margin:0}
.pt-selection-row{display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid transparent;border-radius:7px;cursor:pointer;overflow-wrap:anywhere}
.pt-selection-row:has(input:checked){border-color:${tint(COLORS.accent, 18)};background:${tint(COLORS.accent, 4)}}
.pt-selection-row:hover{background:${COLORS.hover}}
.pt-selection-row input{margin:3px 0 0}
.pt-selection-row>span{min-width:0;font-size:12px;line-height:1.6}
.pt-selection-row small{display:block;font-size:10px;color:${COLORS.muted};margin-top:2px}
.pt-repo{padding:14px 0 2px;margin-top:14px;border-top:1px solid ${COLORS.border}}
.pt-repo-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.pt-repo-head strong{font-size:12px;font-weight:550}
.pt-repo-branch{font:10px/1.6 'SFMono-Regular',Consolas,monospace;color:${COLORS.accent};padding:2px 7px;background:${tint(COLORS.accent, 4)};border-radius:4px;overflow-wrap:anywhere}
.pt-repo-group{margin-top:13px}
.pt-repo-group-title{font-size:10px;color:${COLORS.muted};margin-bottom:5px}
.pt-phases{display:flex;gap:10px;margin-bottom:16px;padding:10px 14px;background:${COLORS.code};border:1px solid ${COLORS.border};border-radius:10px}
.pt-phase{display:flex;align-items:center;gap:9px;flex:1;min-width:0;font-size:11px;color:${COLORS.muted}}
.pt-phase:not(:last-child):after{content:'';height:1px;background:${COLORS.border};flex:1;margin-left:5px}
.pt-phase-dot{display:grid;place-items:center;flex-shrink:0;width:22px;height:22px;border:1px solid ${COLORS.border};border-radius:50%;font-size:10px}
.pt-phase[data-state=done]{color:${COLORS.muted}}
.pt-phase[data-state=done] .pt-phase-dot{background:${tint(COLORS.accent, 7)};border-color:${tint(COLORS.accent, 21)};color:${COLORS.accent}}
.pt-phase[data-state=current]{color:${COLORS.accent}}
.pt-phase[data-state=current] .pt-phase-dot{background:${COLORS.primary};color:${COLORS.onPrimary};border-color:${COLORS.primary}}
.pt-run-primary{min-width:0}
.pt-tabs{display:flex;gap:23px;border-bottom:1px solid ${COLORS.border};margin-bottom:14px}
.pt-tab{display:flex;align-items:center;gap:7px;background:transparent;border:0;border-bottom:2px solid transparent;padding:0 0 12px;color:${COLORS.muted};font-size:12px;cursor:pointer}
.pt-tab[aria-selected=true]{color:${COLORS.accent};border-bottom-color:${COLORS.accent}}
.pt-tab-count{padding:0 6px;background:${tint(COLORS.accent, 7)};border-radius:4px;font-size:10px;color:${COLORS.accent}}
.pt-coverage{min-width:0}
.pt-coverage-summary{font-size:10px;color:${COLORS.muted};line-height:1.9;margin-bottom:12px}
.pt-coverage-group{font-size:11px;font-weight:500;color:${COLORS.muted};margin:0 0 4px;padding-bottom:10px;border-bottom:1px solid ${COLORS.border}}
.pt-direction-row{padding:10px 0;border-bottom:1px solid ${tint(COLORS.muted, 12)}}
.pt-direction-row-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;font-size:11px;margin-bottom:7px;line-height:1.6}
.pt-direction-row-head>span:first-child{min-width:0;overflow-wrap:anywhere}
.pt-direction-row-head>span:last-child{white-space:nowrap;flex-shrink:0}
.pt-direction-row-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;color:${COLORS.muted}}
.pt-filter-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.pt-filter-row>span{width:54px;font-size:10px;color:${COLORS.muted}}
.pt-filter-pill{border:1px solid transparent;border-radius:5px;padding:4px 8px;color:${COLORS.muted};background:${COLORS.neutral};font-size:10px;cursor:pointer}
.pt-filter-pill[aria-pressed=true]{color:${COLORS.accent};background:${tint(COLORS.accent, 7)};border-color:${tint(COLORS.accent, 20)}}
.pt-finding{border-radius:10px!important;padding:16px!important;margin-bottom:12px!important;overflow-wrap:anywhere}
.pt-finding-head{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap}
.pt-finding-title{display:flex;align-items:flex-start;gap:7px;flex:1 1 200px!important;font-size:13px!important;line-height:1.7!important}
.pt-finding-tags{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:10px}
.pt-finding-detail{border-top:1px solid ${tint(COLORS.muted, 15)};padding-top:14px}
.pt-actions{padding:14px 0 16px!important;margin:12px 0 8px!important;border-top:1px solid ${COLORS.border};border-bottom:1px solid ${COLORS.border}}
.pt-timeline{padding-left:0}
.pt-event{position:relative;border:0!important;padding-left:20px}
.pt-event:before{position:absolute;content:'';left:3px;top:22px;bottom:-22px;border-left:1px solid ${COLORS.border}}
.pt-event:last-child:before{display:none}
.pt-event:after{position:absolute;content:'';width:7px;height:7px;left:0;top:20px;background:${COLORS.elevated};border:1px solid ${COLORS.muted};border-radius:50%}
.pt-event-button{display:grid!important;grid-template-columns:57px 62px minmax(0,1fr);gap:10px!important;padding:13px 0!important;font-size:11px!important;line-height:1.8;align-items:start}
.pt-event-detail{margin:0 0 12px;padding:14px!important;background:${COLORS.code};border:1px solid ${COLORS.border};border-radius:8px;overflow-wrap:anywhere}
.pt-empty{padding:36px 22px;border:1px dashed ${COLORS.border};border-radius:10px;text-align:center;color:${COLORS.muted};font-size:12px;line-height:1.9}
.pt-governance-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.pt-governance-metric{background:${COLORS.surface};border:1px solid ${COLORS.border}!important;border-radius:10px!important;padding:16px!important;min-width:0!important}
.pt-governance-metric>div:nth-child(2){font-size:24px!important;margin:8px 0}
@container (max-width:960px){.pt-coverage-grid{grid-template-columns:1fr 1fr}.pt-direction-options{grid-template-columns:1fr}}
@container (max-width:680px){.pt-topbar{padding:10px 16px}.pt-nav-button{padding:7px 10px;gap:6px;font-size:11px}.pt-connection{font-size:9px}.pt-content{padding:16px}.pt-page-head{gap:12px;margin-bottom:14px}.pt-direction-picker-grid{grid-template-columns:1fr}.pt-direction-options{grid-template-columns:1fr 1fr}.pt-wizard-footer{padding:12px;gap:10px}.pt-wizard-footer .pt-note{display:none}.pt-wizard-feedback strong{font-size:10px}.pt-wizard-actions{gap:6px}.pt-wizard-actions .pt-button{padding:8px 10px}.pt-phases{padding:10px;gap:6px}.pt-phase{gap:6px;font-size:10px}.pt-phase:not(:last-child):after{margin-left:0}.pt-phase-dot{width:19px;height:19px}.pt-governance-metrics{grid-template-columns:1fr 1fr}.pt-run-head{flex-wrap:wrap}.pt-run-head .pt-toolbar{width:100%}.pt-run-summary{gap:8px}.pt-coverage-header{align-items:flex-start;flex-wrap:wrap}}
@container (max-width:420px){.pt-topbar{padding:9px 14px;gap:8px}.pt-nav-button{padding:6px 8px}.pt-nav-button svg{display:none}.pt-connection{max-width:125px;overflow-wrap:anywhere}.pt-content{padding:14px}.pt-direction-options,.pt-coverage-grid{grid-template-columns:1fr}.pt-setup-steps{gap:6px;padding:6px}.pt-setup-steps button{gap:6px;font-size:11px;padding:5px}.pt-wizard-body{padding:12px}.pt-wizard-feedback{flex:1}.pt-scope-review{gap:7px}.pt-event-button{grid-template-columns:50px minmax(0,1fr);gap:5px!important}.pt-event-button>span:nth-child(2){grid-column:1;grid-row:2;font-size:9px}.pt-event-button>span:last-child{grid-column:2;grid-row:1/3}.pt-phase{flex-direction:column;gap:5px}.pt-phase:after{display:none}.pt-finding{padding:12px!important}}
.pt-app input.pt-switch{appearance:none;width:34px;height:20px;border-radius:12px;border:1px solid ${COLORS.border};background:${COLORS.neutral};position:relative;margin:0;cursor:pointer;transition:background .15s}
.pt-app input.pt-switch:after{content:'';position:absolute;width:12px;height:12px;border-radius:50%;left:3px;top:3px;background:${COLORS.muted};transition:transform .15s}
.pt-app input.pt-switch:checked{background:${COLORS.primary};border-color:${COLORS.primary}}
.pt-app input.pt-switch:checked:after{background:${COLORS.onPrimary};transform:translateX(14px)}
.pt-app input.pt-switch:disabled{opacity:.45;cursor:progress}
.pt-setting>div{font-size:11px;overflow-wrap:anywhere}
@media (prefers-reduced-motion:reduce){.pt-app *{animation:none!important;transition:none!important}}
`;
