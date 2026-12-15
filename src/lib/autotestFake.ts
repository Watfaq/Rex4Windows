// A stand-in for Claude Code in self-tests: node -e '<this>' <mode>. Draws its screen and input
// box and reports its status as Claude Code does ("working" also with only background tasks left),
// prints what it gets (GOT, or EARLY in the middle of a turn) and each Esc. What is pasted shows in
// the box; an Enter right behind a paste is lost (LOST), as with Claude Code. Modes: "idle"; "busy"
// (a turn, over after 45 s); "lazy" (idle; a paste shows up late, and two Enters are lost); the
// others: see autotestE.ts. Ctrl+A / Ctrl+B put an unsent draft in the box / empty it; Ctrl+E /
// Ctrl+F start / end a turn. No single quotes in it.
export const CLAUDE_FAKE = [
  String.raw`const C=String.fromCharCode,E=C(27),m=process.argv[1],R=C(0x2500).repeat(40),plain=["idle","busy","lazy"].includes(m);`,
  String.raw`let run=!["bg","ask","idraft","hint","idle","lazy"].includes(m),log=[],pend="",at=0,lose=m==="lazy"?2:0,raw="";`,
  String.raw`let box=/draft/.test(m)?"half a thought":m==="hint"?E+"[7mg"+E+"[27m"+E+"[2mo ahead, push it"+E+"[22m":"";`,
  String.raw`const st=s=>process.stdout.write(E+"]7501;"+s+":app=claude-code"+E+C(92));`,
  String.raw`const draw=()=>{const o=["MODE:"+m,...log];if(m==="ask")o.push("Do you want to proceed?","1. Yes","2. No");else{if(run)o.push(C(0xb7)+" Cogitating"+C(0x2026)+" (1m 2s)");o.push(R,C(0x276f)+" "+(pend||box),R,"  auto mode on"+(run?" "+C(0xb7)+" esc to interrupt":" "+C(0xb7)+" 1 shell"))}process.stdout.write(E+"[2J"+E+"[H"+o.join(C(13,10)))};`,
  String.raw`st(m==="ask"?"state=blocked":m==="idle"||m==="lazy"?"state=done":"state=working");if(m!=="ask"&&!plain)st("id=bash1:state=working");`,
  String.raw`if(m==="busy")setTimeout(()=>{run=false;st("state=done");draw()},45000);draw();process.stdin.setRawMode(true);process.stdin.setEncoding("utf8");`,
  String.raw`const paste=t=>{const show=()=>{pend+=t;at=Date.now();draw()};if(m==="lazy"){at=Infinity;setTimeout(show,1200)}else show()};`,
  String.raw`const enter=()=>{if(Date.now()-at<100||lose>0){if(at!==Infinity)lose--;log.push("LOST");return}if(pend)log.push((run?"EARLY:":"GOT:")+pend);pend=""};`,
  String.raw`process.stdin.on("data",b=>{raw+=b.toString();while(raw){if(raw.startsWith(E+"[200~")){const e=raw.indexOf(E+"[201~");if(e<0)return;const t=raw.slice(6,e);raw=raw.slice(e+6);paste(t);continue}if(raw.length>1&&(E+"[200~").startsWith(raw))return;`,
  String.raw`const x=/^\x1b(\[27[;\d]*u)?/.exec(raw);if(x){raw=raw.slice(x[0].length);log.push("ESC");if(m!=="deaf"&&m!=="ask")setTimeout(()=>{run=false;draw()},700);continue}`,
  String.raw`const c=raw[0];raw=raw.slice(1);if(c===C(3))process.exit(0);else if(c===C(1))box="half a thought";else if(c===C(2))box=pend="";else if(c===C(5)||c===C(6))run=c===C(5);else if(c===C(13)||c===C(10))enter();else if(c>=" ")pend+=c}draw()})`,
].join("");
