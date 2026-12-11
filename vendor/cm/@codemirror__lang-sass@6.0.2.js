/**
 * Bundled by jsDelivr using Rollup v4.62.2 and esbuild v0.28.1.
 * Original file: /npm/@codemirror/lang-sass@6.0.2/dist/index.js
 *
 * Do NOT use SRI with dynamically generated files! More information: https://www.jsdelivr.com/using-sri-with-dynamic-files
 */
import{parser as s}from"./@lezer__sass@1.1.0.js";import{LRLanguage as d,foldNodeProp as a,foldInside as i,indentNodeProp as n,continuedIndent as m,LanguageSupport as l}from"./@codemirror__language@6.13.1.js";import{defineCSSCompletionSource as p}from"./@codemirror__lang-css@6.3.1.js";const o=d.define({name:"sass",parser:s.configure({props:[a.add({Block:i,Comment(e,r){return{from:e.from+2,to:r.sliceDoc(e.to-2,e.to)=="*/"?e.to-2:e.to}}}),n.add({Declaration:m()})]}),languageData:{commentTokens:{block:{open:"/*",close:"*/"},line:"//"},indentOnInput:/^\s*\}$/,wordChars:"$-"}}),u=o.configure({dialect:"indented",props:[n.add({"Block RuleSet":e=>e.baseIndent+e.unit}),a.add({Block:e=>({from:e.from,to:e.to})})]}),t=p(e=>e.name=="VariableName"||e.name=="SassVariableName");function c(e){return new l(e?.indented?u:o,o.data.of({autocomplete:t}))}export{c as sass,t as sassCompletionSource,o as sassLanguage};
