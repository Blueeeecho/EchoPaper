/** A GFM table has one physical line per row. Keep original cell offsets for lossless edits. */
export interface GridCell {from:number;to:number;raw:string}
export interface MarkdownGrid {text:string;rows:GridCell[][];rules:string[];width:number}
export type GridAction='addRow'|'addColumn'|'deleteRow'|'deleteColumn'|'left'|'center'|'right';
export const maxGridCells=50000;
export const cellText=(cell?:GridCell)=>(cell?.raw??'').replace(/(\\+)\|/g,(_,slashes:string)=>'\\'.repeat(Math.floor(slashes.length/2))+'|');
const encode=(value:string)=>value.replace(/[\r\n]+/g,' ').replace(/(\\*)\|/g,(_,slashes:string)=>slashes.repeat(2)+'\\|');

/** Keep the style of a whole result cell when the author replaces its number. */
export function editableCell(text:string){
 const match=/^(\*\*|__|~~|\*|_|\x60)([^\s*_\x60~](?:[^*_\x60~]*[^\s*_\x60~])?)\1$/.exec(text);
 const token=match?.[1]??'';
 const style=token==='~~'?'strike':token.length===2?'bold':token==='\x60'?'code':token?'italic':'';
 return {value:match?.[2]??text,token,style};
}
export const wrapCell=(value:string,token:string)=>token&&value.trim()?token+value.trim()+token:value;

function splitRow(line:string,offset:number){
 const cuts:number[]=[];
 let escaped=false;
 for(let i=0;i<line.length;i++){
  if(line[i]==='|'&&!escaped)cuts.push(i);
  escaped=!escaped&&line[i]==='\\';
 }
 if(!cuts.length||line.slice(0,cuts[0]).trim())cuts.unshift(-1);
 if(!cuts.length||line.slice(cuts[cuts.length-1]+1).trim()||cuts.length===1)cuts.push(line.length);
 const cells:GridCell[]=[];
 for(let i=1;i<cuts.length;i++){
  const start=cuts[i-1]+1,part=line.slice(start,cuts[i]),raw=part.trim();
  const from=offset+start+(raw?part.indexOf(raw):Math.floor(part.length/2));
  cells.push({from,to:from+raw.length,raw});
 }
 return cells;
}

export function parseGrid(text:string):MarkdownGrid|undefined{
 const lines=text.split('\n');
 if(lines.length<2)return;
 let offset=0;
 const rows=lines.map(line=>{const row=splitRow(line,offset);offset+=line.length+1;return row;});
 const rules=rows.splice(1,1)[0].map(c=>c.raw);
 if(!rules.length||rules.length!==rows[0].length||rules.some(rule=>!/^:?-+:?$/.test(rule)))return;
 const width=rows.reduce((w,row)=>Math.max(w,row.length),rules.length);
 return {text,rows,rules,width};
}

const rowText=(row:string[])=>'| '+row.join(' | ')+' |';
function serialize(rows:string[][],rules:string[]){
 const width=rows.reduce((w,row)=>Math.max(w,row.length),rules.length);
 const lines=rows.map(row=>rowText(Array.from({length:width},(_,i)=>row[i]??'')));
 lines.splice(1,0,rowText(Array.from({length:width},(_,i)=>rules[i]||'---')));
 return lines.join('\n');
}
export function newTable(){
 return serialize([['列 1','列 2','列 3'],[],[]],['---','---','---']);
}
function matrix(grid:MarkdownGrid){
 return grid.rows.map(row=>Array.from({length:grid.width},(_,c)=>row[c]?.raw??''));
}

export function writeCell(grid:MarkdownGrid,r:number,c:number,value:string){
 const cell=grid.rows[r]?.[c],encoded=encode(value);
 if(cell){
  if(value===cellText(cell))return grid.text;
  const before=grid.text.slice(0,cell.from),after=grid.text.slice(cell.to);
  // Empty edge cells need explicit pipes. A final backslash must not escape the next divider.
  const atEdge=!before||before.endsWith('\n')||!after||after.startsWith('\n');
  if((encoded.trim()||!atEdge)&&!(encoded.endsWith('\\')&&after.startsWith('|'))){
   const candidate=before+encoded+after;
   const updated=parseGrid(candidate);
   if(updated&&updated.rows[r]?.length===grid.rows[r].length&&updated.rows[r]?.[c]?.raw===encoded.trim())return candidate;
  }
 }
 const data=matrix(grid);data[r][c]=encoded;
 return serialize(data,grid.rules);
}

export function changeGrid(grid:MarkdownGrid,r:number,c:number,action:GridAction){
 const rows=matrix(grid),rules=Array.from({length:grid.width},(_,i)=>grid.rules[i]||'---');
 switch(action){
  case 'addRow':rows.splice(++r,0,Array(grid.width).fill(''));break;
  case 'addColumn':c++;for(const row of rows)row.splice(c,0,'');rules.splice(c,0,'---');break;
  case 'deleteRow':if(r>0){rows.splice(r,1);r=Math.min(r,rows.length-1);}break;
  case 'deleteColumn':if(grid.width>1){for(const row of rows)row.splice(c,1);rules.splice(c,1);c=Math.min(c,rules.length-1);}break;
  default:rules[c]=({left:':---',right:'---:',center:':---:'})[action];
 }
 return {text:serialize(rows,rules),r,c};
}

/** Delete selected axes in one operation. The header and at least one column are required. */
export function deleteGridAxes(grid:MarkdownGrid,axis:'rows'|'columns',indexes:readonly number[]){
 const length=axis==='rows'?grid.rows.length:grid.width;
 const removed=new Set(indexes);
 const original=Array.from({length},(_,index)=>index);
 const order=original.filter(index=>!removed.has(index)||(axis==='rows'&&index===0));
 if(!order.length||order.length===length)return {text:grid.text,order:original};
 if(axis==='rows'){
  const lines=grid.text.split('\n');
  return {text:[lines[0],lines[1],...order.slice(1).map(index=>lines[index+1])].join('\n'),order};
 }
 const rows=grid.rows.map(row=>order.map(index=>row[index]?.raw??''));
 return {text:serialize(rows,order.map(index=>grid.rules[index]||'---')),order};
}

export function gridTSV(grid:MarkdownGrid,rows:readonly number[],columns:readonly number[],selected?:ReadonlySet<number>){
 return rows.map(r=>columns.map(c=>selected&&!selected.has(r*grid.width+c)?'':editableCell(cellText(grid.rows[r]?.[c])).value).join('\t')).join('\n');
}

function replacementCell(cell:GridCell|undefined,value:string){
 const token=editableCell(cellText(cell)).token;
 return encode(editableCell(value).token?value:wrapCell(value,token));
}

export function fillGrid(grid:MarkdownGrid,rows:readonly number[],columns:readonly number[],value:string|((raw:string,row:number,column:number)=>string),selected?:ReadonlySet<number>){
 const selectedRows=[...new Set(rows)].filter(r=>Number.isInteger(r)&&r>=0&&r<grid.rows.length);
 const selectedColumns=[...new Set(columns)].filter(c=>Number.isInteger(c)&&c>=0&&c<grid.width);
 const data=matrix(grid);
 const edits:{cell:GridCell;raw:string}[]=[];
 let needsSerialization=false;
 for(const r of selectedRows){
  for(const c of selectedColumns){
   if(selected&&!selected.has(r*grid.width+c))continue;
   const cell=grid.rows[r][c],raw=typeof value==='function'?value(cell?.raw??'',r,c):replacementCell(cell,value);
   if(raw===(cell?.raw??''))continue;
   data[r][c]=raw;
   if(cell)edits.push({cell,raw});
   else needsSerialization=true;
  }
 }
 if(needsSerialization)return serialize(data,grid.rules);
 edits.sort((a,b)=>a.cell.from-b.cell.from);
 const parts:string[]=[];
 let offset=0;
 for(const {cell,raw} of edits){
  parts.push(grid.text.slice(offset,cell.from),raw);
  offset=cell.to;
 }
 const candidate=parts.join('')+grid.text.slice(offset);
 const parsed=parseGrid(candidate);
 if(parsed&&parsed.rows.length===grid.rows.length&&parsed.rows.every((row,r)=>
  row.length===grid.rows[r].length&&row.every((cell,c)=>cell.raw===data[r][c].trim())
 ))return candidate;
 return serialize(data,grid.rules);
}

/** Paste a rectangular selection copied from a spreadsheet without discarding surrounding data. */
export function pasteGrid(grid:MarkdownGrid,r:number,c:number,text:string){
 return pasteVisibleGrid(grid,r,c,text,new Set(),new Set());
}

export function pasteVisibleGrid(grid:MarkdownGrid,r:number,c:number,text:string,hiddenRows:ReadonlySet<number>,hiddenColumns:ReadonlySet<number>){
 if(!Number.isInteger(r)||!Number.isInteger(c)||r<0||c<0||r>=maxGridCells||c>=maxGridCells)return;
 const values=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n').map(line=>line.split('\t'));
 let columnCount=0;
 for(const row of values)columnCount=Math.max(columnCount,row.length);
 const rowIndexes=visibleIndexes(r,values.length,hiddenRows);
 const columnIndexes=visibleIndexes(c,columnCount,hiddenColumns);
 const height=Math.max(grid.rows.length,rowIndexes[rowIndexes.length-1]+1);
 const width=Math.max(grid.width,columnIndexes[columnIndexes.length-1]+1);
 if(width*height>maxGridCells)return;
 const rows=matrix(grid);
 while(rows.length<height)rows.push([]);
 values.forEach((valuesRow,i)=>{
  const r=rowIndexes[i];
  valuesRow.forEach((value,j)=>{
   const c=columnIndexes[j];
   rows[r][c]=replacementCell(grid.rows[r]?.[c],value);
  });
 });
 return serialize(rows,grid.rules);
}

function visibleIndexes(start:number,count:number,hidden:ReadonlySet<number>){
 const indexes:number[]=[];
 for(let index=start;indexes.length<count;index++){
  if(!hidden.has(index))indexes.push(index);
 }
 return indexes;
}

export function alignGridColumns(grid:MarkdownGrid,columns:readonly number[],alignment:'left'|'center'|'right'){
 const rules=Array.from({length:grid.width},(_,i)=>grid.rules[i]||'---');
 for(const column of columns)rules[column]=({left:':---',right:'---:',center:':---:'})[alignment];
 return serialize(matrix(grid),rules);
}

/** A multi-cell paste never overwrites a hole between two Ctrl/Cmd selections. */
export function pasteGridSelection(grid:MarkdownGrid,selection:{rows:number[];columns:number[];cells:ReadonlySet<number>},text:string){
 const values=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n').map(line=>line.split('\t'));
 if(values.length!==selection.rows.length||values.some(row=>row.length!==selection.columns.length))return;
 const rows=new Map(selection.rows.map((r,i)=>[r,i]));
 const columns=new Map(selection.columns.map((c,i)=>[c,i]));
 return fillGrid(grid,selection.rows,selection.columns,(_,r,c)=>
  replacementCell(grid.rows[r]?.[c],values[rows.get(r)!][columns.get(c)!]),selection.cells);
}
