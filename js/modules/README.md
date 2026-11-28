# Source modules

These are ordered source fragments for the legacy DSP application. `npm run build` concatenates them into `js/app.js` as one classic script. This preserves shared lexical state and the tested DSP algorithms while separating responsibilities for maintenance. Do not load these fragments individually in the browser.
