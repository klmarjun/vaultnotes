/**
 * Bundled by jsDelivr using Rollup v4.62.2 and esbuild v0.28.1.
 * Original file: /npm/@codemirror/lang-rust@6.0.2/dist/index.js
 *
 * Do NOT use SRI with dynamically generated files! More information: https://www.jsdelivr.com/using-sri-with-dynamic-files
 */
import{parser as r}from"./@lezer__rust@1.0.3.js";import{LRLanguage as s,indentNodeProp as a,continuedIndent as t,foldNodeProp as i,foldInside as u,LanguageSupport as m}from"./@codemirror__language@6.13.1.js";const o=s.define({name:"rust",parser:r.configure({props:[a.add({IfExpression:t({except:/^\s*({|else\b)/}),"String BlockComment":()=>null,AttributeItem:e=>e.continue(),"Statement MatchArm":t()}),i.add(e=>{if(/(Block|edTokens|List)$/.test(e.name))return u;if(e.name=="BlockComment")return n=>({from:n.from+2,to:n.to-2})})]}),languageData:{commentTokens:{line:"//",block:{open:"/*",close:"*/"}},indentOnInput:/^\s*(?:\{|\})$/,closeBrackets:{stringPrefixes:["b","r","br"]}}});function d(){return new m(o)}export{d as rust,o as rustLanguage};
