export function obj(value: unknown, name: string): Record<string,unknown> {
  if (!value || typeof value!=="object" || Array.isArray(value)) throw new Error(name+" must be an object");
  return value as Record<string,unknown>;
}

export function only(value: Record<string,unknown>, fields: string[], name: string) {
  const extra=Object.keys(value).find(key=>!fields.includes(key));
  if (extra) throw new Error(name+" has unknown field "+extra);
}

export function id(value: unknown, name: string): string {
  if (typeof value!=="string" || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(value)) {
    throw new Error(name+" must be an identifier");
  }
  return value;
}

export function int(value: unknown,name: string,min=0,max=1_000_000): number {
  const number = typeof value==="string" && /^(0|[1-9][0-9]{0,8})$/.test(value) ? Number(value) : value;
  if (typeof number!=="number" || !Number.isSafeInteger(number) || number<min || number>max) {
    throw new Error(name+" out of bounds");
  }
  return number;
}

export function signed(value: unknown,name: string,min=-1_000_000,max=1_000_000): number {
  const number = typeof value==="string" && /^-?(0|[1-9][0-9]{0,8})$/.test(value) ? Number(value) : value;
  if (typeof number!=="number" || !Number.isSafeInteger(number) || number<min || number>max) {
    throw new Error(name+" out of bounds");
  }
  return number;
}

export function optionalText(value: unknown,name: string,max=160): string {
  if (value==="") return "";
  return valueText(value,name,max);
}

export function valueText(value: unknown,name: string,max=160): string {
  if (typeof value!=="string" || !value.trim() || Buffer.byteLength(value)>max || value.includes("\0")) {
    throw new Error(name+" requires bounded text");
  }
  return value.normalize("NFC");
}

export function sha(value: unknown,name: string): string {
  if (typeof value!=="string" || !/^[0-9a-f]{64}$/.test(value)) throw new Error(name+" is not a SHA-256 digest");
  return value;
}

export function many<T>(value: unknown,name: string,min:number,max:number,read:(item:unknown)=>T) {
  if (!Array.isArray(value) || value.length<min || value.length>max) throw new Error(name+" has invalid item count");
  return value.map(read);
}

export function lex(a:string,b:string) {
  return a<b?-1:a>b?1:0;
}

export function unique(ids: string[], name: string) {
  if (new Set(ids).size!==ids.length) throw new Error("duplicate "+name);
}
