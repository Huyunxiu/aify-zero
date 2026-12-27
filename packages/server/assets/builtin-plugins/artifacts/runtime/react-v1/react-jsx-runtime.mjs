var p=Object.create;var n=Object.defineProperty;var v=Object.getOwnPropertyDescriptor;var k=Object.getOwnPropertyNames;var T=Object.getPrototypeOf,f=Object.prototype.hasOwnProperty;var d=(t,r)=>()=>{try{return r||t((r={exports:{}}).exports,r),r.exports}catch(e){throw r=0,e}};var _=(t,r,e,o)=>{if(r&&typeof r=="object"||typeof r=="function")for(let s of k(r))!f.call(t,s)&&s!==e&&n(t,s,{get:()=>r[s],enumerable:!(o=v(r,s))||o.enumerable});return t};var m=(t,r,e)=>(e=t!=null?p(T(t)):{},_(r||!t||!t.__esModule?n(e,"default",{value:t,enumerable:!0}):e,t));var E=d(l=>{"use strict";var c=Symbol.for("react.transitional.element"),A=Symbol.for("react.fragment");function x(t,r,e){var o=null;if(e!==void 0&&(o=""+e),r.key!==void 0&&(o=""+r.key),"key"in r){e={};for(var s in r)s!=="key"&&(e[s]=r[s])}else e=r;return r=e.ref,{$$typeof:c,type:t,key:o,ref:r!==void 0?r:null,props:e}}l.Fragment=A;l.jsx=x;l.jsxs=x});var a=d((R,i)=>{"use strict";i.exports=E()});var u=m(a()),j=u.default??u,q=j,{Fragment:w,jsx:C,jsxs:M}=j;export{w as Fragment,q as default,C as jsx,M as jsxs};
/*! Bundled license information:

react/cjs/react-jsx-runtime.production.js:
  (**
   * @license React
   * react-jsx-runtime.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)
*/
