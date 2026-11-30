import {assertJsonData} from './capabilities.js';

export const LINE_PLAN_VERSION='satsuki-compact-plan/1';
export const LINE_CREATE_SETTING_FIELDS=Object.freeze(['value','min','max','step','options']);
export const LINE_FIELD_ORDER=Object.freeze(['repeat','label','prefix','text','title','placeholder','bind','action','variant',...LINE_CREATE_SETTING_FIELDS]);
export const LINE_TEXT_FIELDS=Object.freeze(['label','prefix','text','title','placeholder','variant']);
export const LINE_EDIT_ACTIONS=Object.freeze(['set','unset','add','remove','move','replace']);
export const LINE_EDIT_COMMANDS=Object.freeze([...LINE_EDIT_ACTIONS,'insert']);
export const LINE_GRAMMAR_LIMITS=Object.freeze({
  maxDepth:4,maxItems:32,maxRepeat:12,maxText:80,maxOptions:32,maxActions:8,
  maxExpandedOperations:32,maxProperties:8,maxValueDepth:4,maxArrayItems:32,maxObjectProperties:8,
});

const JSON_SCHEMA_TYPES=new Set(['string','number','integer','boolean','null','array','object']);
const LEGACY_FIELDS=new Set(LINE_FIELD_ORDER);

function schemaTypes(schema){return Array.isArray(schema?.type)?schema.type:[schema?.type];}
function supportsLineProperty(schema){
  return schema&&(schema.$ref==='node'||schemaTypes(schema).length>0&&schemaTypes(schema).every(type=>JSON_SCHEMA_TYPES.has(type)));
}
function jsonField(schema){return{kind:'property',encoding:'json',schema:structuredClone(schema)};}

/**
 * Derive syntax vocabulary and field schemas from host-qualified recipes.
 * The static field prefix is protocol compatibility; new descriptor fields are
 * sorted so semantically identical capability objects produce identical syntax.
 * @param {{capabilities:any,recipes:any,qualification?:{types:string[],layouts:string[]}}} options
 */
export function deriveLineSyntax({capabilities,recipes,qualification}){
  const candidates={};
  for(const[name,recipe]of Object.entries(recipes.types)){
    const astType=recipe.astType??name;
    const descriptor=capabilities.types[astType];
    if(descriptor?.generation!==true)continue;
    const metadata={};
    for(const field of recipe.properties??[]){
      const schema=descriptor.properties?.[field];
      if(field==='items'&&recipe.children==='ordered')continue;
      if(descriptor.bindings?.[field])metadata[field]={kind:'reference',encoding:'reference'};
      else if(descriptor.events?.[field])metadata[field]={kind:'reference',encoding:'reference'};
      else if(!supportsLineProperty(schema))continue;
      else metadata[field]=jsonField(schema);
    }
    if(recipe.repeat){
      metadata.repeat={kind:'control',encoding:'integer'};
      metadata.prefix={kind:'property',encoding:'json',schema:{type:'string',required:false}};
    }
    if(recipe.label&&descriptor.properties?.label&&!metadata.label)metadata.label=jsonField(descriptor.properties.label);
    if(recipe.titleChild)metadata.title={kind:'property',encoding:'json',schema:{type:'string',required:false}};
    if(recipe.children==='ordered')metadata.items={kind:'children',encoding:'children'};
    candidates[name]={astType,metadata,repeat:recipe.repeat===true,children:recipe.children==='ordered'};
  }
  const layouts=Object.fromEntries(Object.entries(recipes.layouts).filter(([,recipe])=>!recipe.arity&&!recipe.ratioProperty&&candidates[recipe.rootType]?.children));
  if(qualification!==undefined){
    assertJsonData(qualification);
    if(!qualification||Object.keys(qualification).sort().join(',')!=='layouts,types')throw new TypeError('qualification requires exactly types and layouts');
    for(const[key,available]of [['types',candidates],['layouts',layouts]]){
      const names=qualification[key];
      if(!Array.isArray(names)||new Set(names).size!==names.length||names.some(name=>typeof name!=='string'||!Object.hasOwn(available,name)))throw new TypeError(`Invalid qualification ${key}`);
      for(const name of Object.keys(available))if(!names.includes(name))delete available[name];
    }
  }
  const appended=[...new Set(Object.values(candidates).flatMap(({metadata})=>Object.entries(metadata)
    .filter(([field,entry])=>!LEGACY_FIELDS.has(field)&&entry.encoding!=='children')
    .map(([field])=>field)))].sort();
  const fieldOrder=[...LINE_FIELD_ORDER,...appended];
  const types=Object.fromEntries(Object.entries(candidates).map(([name,candidate])=>{
    const fields=fieldOrder.filter(field=>candidate.metadata[field]&&candidate.metadata[field].encoding!=='children');
    if(candidate.metadata.items?.encoding==='children')fields.push('items');
    const fieldMetadata=Object.fromEntries(fields.map(field=>[field,candidate.metadata[field]]));
    return[name,{astType:candidate.astType,fields,fieldMetadata,repeat:candidate.repeat,children:candidate.children}];
  }));
  return{types,layouts,fieldOrder};
}
