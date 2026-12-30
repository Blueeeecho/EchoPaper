import {markdown,markdownLanguage} from '@codemirror/lang-markdown';

// Accept common CJK input and compact subheadings without interpreting #issue tags as titles.
const compactHeading=/^([#＃]{1,6})(?![#＃])/u;
export function headingLevel(text:string){
 const marks=compactHeading.exec(text)?.[1];
 if(!marks)return 0;
 const next=text.slice(marks.length);
 return !next||marks.length>=3||/^[\s\p{Script=Han}]/u.test(next)?marks.length:0;
}
function extendedHeading(text:string){
 const level=headingLevel(text);
 // Leave standard ATX headings (and their closing markers) to the Markdown parser.
 return /^#{1,6}(?:[ \t]|$)/.test(text)?0:level;
}

export const researchMarkdownLanguage=markdown({
 base:markdownLanguage,
 completeHTMLTags:false,
 extensions:{
  parseBlock:[{
   name:'ExtendedHeading',
   before:'ATXHeading',
   parse(context,line){
    const level=extendedHeading(line.text.slice(line.pos));
    if(!level)return false;
    const from=context.lineStart+line.pos,end=context.lineStart+line.text.length;
    const mark=context.elt('HeaderMark',from,from+level);
    const content=context.parser.parseInline(line.text.slice(line.pos+level),from+level);
    context.nextLine();
    context.addElement(context.elt('ATXHeading'+level,from,end,[mark,...content]));
    return true;
   },
   endLeaf(_context,line){
    return line.indent-line.baseIndent<4&&!!extendedHeading(line.text.slice(line.pos));
   },
  }],
 },
});
