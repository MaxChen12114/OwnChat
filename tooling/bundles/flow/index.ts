/* 节点工作台 · 页面入口 (flow/index.ts) — bundle 源（ESM）
   对应 public/tools/flow/index.html 末尾原来的四条 classic <script>：

     engine.js → nodes.js → canvas.js → help.js

   esbuild 按 import 图求值，顺序在这里就是加载顺序：先装引擎、再注册节点包、再建画布与调色板、
   最后注入「帮助」按钮。页面只保留一条 <script src="/bundles/flow/flow.js">，四份产物的
   全局耦合（window.NodeEngine + 加载次序）收成一个显式装配面。 */
import "./nodes.ts";
import { installCanvas } from "./canvas.ts";
import { installHelp } from "./help.ts";

installCanvas();
installHelp();
