const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const s={exports:{},require:n=>n==='vscode'?{EndOfLine:{CRLF:2}}:require(n)};
vm.runInNewContext(fs.readFileSync('extension.js','utf8')+';exports.cells=buildCells;',s);
const examples=[
 ['# %% real','text = """','# %% inside literal','# %%> inside literal','"""','# %% real end','2'],
 ['# %% real','#= comment','#= deeper =#','# %% inside comment','=#','# %% real end','2'],
 ['# %% real','cmd = `echo','# %% inside command','`','# %% real end','2'],
 ['# %% real','str = "multiple','# %% inside literal','lines"','# %% real end','2'],
 ['# %% real','str = """unterminated','# %% inside literal']];
for(const lines of examples){
 let text=lines.join('\n');let d={lineCount:lines.length,lineAt:i=>({text:lines[i]}),getText:()=>text};
 const actual=Array.from(s.exports.cells(d,[/^# %%/]),c=>c.start);
 assert.deepEqual(actual,lines.flatMap((l,i)=>l.startsWith('# %% real')?[i]:[]));
}
console.log('PASS real markers around Julia strings, commands and nested block comments')
