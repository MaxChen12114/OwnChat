/**
 * The group builder's stylesheet, verbatim from the wiring that used to carry it.
 *
 * The two WeChat greens are interpolated from the host file so the panel and the builder agree on one
 * pair of colours; everything else is the old cascade in the old order.
 * @module services/ui/wechat-group/styles
 */

import { WX_GREEN, WX_GREEN_SOFT } from "../wechat-group";

/** The `<style>` element id; the builder probes it before injecting. */
export const WG_STYLE_ID = "wgStyles";

export function wechatGroupCss(): string {
  return [
    "#wgMask{position:fixed;inset:0;z-index:30;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);}",
    "#wgMask.open{display:flex;}",
    "#wgPanel{width:min(560px,94vw);max-height:86vh;overflow-y:auto;border-radius:16px;background:var(--bg);color:inherit;border:1px solid var(--border);box-shadow:0 30px 80px rgba(0,0,0,.45);font-family:inherit;}",
    "#wgPanel .wg-bd-head{display:flex;align-items:center;gap:8px;padding:15px 18px;border-bottom:1px solid var(--border);font-size:16px;font-weight:600;}",
    "#wgPanel .wg-bd-body{padding:16px 18px;}",
    ".wg-desc{font-size:12px;color:var(--muted);line-height:1.6;margin-bottom:14px;}",
    ".wg-flabel{font-size:12px;color:var(--muted);margin-bottom:6px;}",
    ".wg-name{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--input-border);background:var(--input-bg);color:inherit;outline:none;font-size:14px;margin-bottom:16px;box-sizing:border-box;}",
    ".wg-name:focus{border-color:" + WX_GREEN + ";}",
    ".wg-selrow{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;}",
    ".wg-count{font-size:12px;color:" + WX_GREEN + ";font-weight:600;}",
    ".wg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin-bottom:16px;}",
    ".wg-card{display:flex;align-items:center;gap:8px;padding:9px 11px;border-radius:12px;cursor:pointer;text-align:left;border:1px solid var(--border);background:var(--bubble-ai);color:inherit;transition:border-color .15s,background .15s;}",
    ".wg-card.on{border-color:" + WX_GREEN + ";background:" + WX_GREEN_SOFT + ";}",
    ".wg-card-ava{font-size:20px;flex:0 0 auto;}",
    ".wg-card-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;}",
    ".wg-card-mark{flex:0 0 auto;width:20px;height:20px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;color:var(--muted);border:1px solid var(--border);}",
    ".wg-card.on .wg-card-mark{color:#fff;background:" + WX_GREEN + ";border-color:" + WX_GREEN + ";}",
    ".wg-foot{display:flex;gap:10px;justify-content:flex-end;}",
    ".wg-btn{padding:9px 18px;border-radius:10px;cursor:pointer;font-size:14px;border:1px solid var(--border);background:transparent;color:inherit;}",
    ".wg-btn-go{border:none;background:" + WX_GREEN + ";color:#fff;font-weight:600;}",
    ".wg-btn-go:disabled{opacity:.45;cursor:not-allowed;}",
    "#wechatGroupHeader{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:9px 12px;border-radius:0 0 12px 12px;background:var(--bg);border-bottom:1px solid var(--border);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);}",
    "#wechatGroupHeader .wg-h-avs{display:flex;align-items:center;flex:0 0 auto;}",
    "#wechatGroupHeader .wg-h-av{width:24px;height:24px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;background:var(--bubble-ai);border:1px solid var(--border);margin-left:-5px;}",
    "#wechatGroupHeader .wg-h-av:first-child{margin-left:0;}",
    "#wechatGroupHeader .wg-h-extra{font-size:11px;color:var(--muted);margin-left:4px;}",
    "#wechatGroupHeader .wg-h-title{flex:1;min-width:0;text-align:center;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    "#wechatGroupHeader .wg-h-title small{font-weight:400;color:var(--muted);font-size:12px;margin-left:3px;}",
    "#wechatGroupHeader .wg-h-menu{position:relative;flex:0 0 auto;}",
    "#wechatGroupHeader .wg-h-btn{width:30px;height:30px;border-radius:8px;border:1px solid var(--border);background:transparent;color:inherit;cursor:pointer;font-size:16px;line-height:1;}",
    "#wechatGroupHeader .wg-h-btn:hover{background:var(--bubble-ai);}",
    "#wechatGroupHeader .wg-h-pop{position:absolute;right:0;top:36px;min-width:140px;padding:4px;background:var(--bg);border:1px solid var(--border);border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,.35);display:none;flex-direction:column;gap:2px;z-index:6;}",
    "#wechatGroupHeader .wg-h-menu.open .wg-h-pop{display:flex;}",
    "#wechatGroupHeader .wg-h-item{padding:8px 10px;border-radius:7px;border:none;background:transparent;color:inherit;text-align:left;font-size:13px;cursor:pointer;}",
    "#wechatGroupHeader .wg-h-item:hover{background:var(--bubble-ai);}",
  ].join("");
}
