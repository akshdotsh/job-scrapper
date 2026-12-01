// Category and seniority from the job title.
import type { Category, Seniority } from './types';

// First match wins, so the order carries the judgement: explicit phrases that override the
// head noun come first ("Sales Engineer" is sales), then strong nouns (engineer, designer),
// then the business functions.
const CATEGORY_RULES: [RegExp, Category][] = [
  [/\brecruit|\btalent acquisition\b|\bsourcer\b|\bheadhunter\b/, 'people'],
  [/\bproduct marketing\b|\bdeveloper (?:advocate|relations|evangelist)\b|\bdevrel\b/, 'marketing'],
  [/\b(?:sales|solutions?|pre-?sales) (?:engineer|consultant)|\bsales development\b/, 'sales'],
  [
    /\b(?:support|customer success|customer support|technical support) engineer|\bcustomer (?:support|success|service|experience|care|happiness|advocate)\b|\btechnical support\b|\bhelp ?desk\b|\bservice desk\b|\btechnical account manager\b/,
    'support',
  ],
  [/\bdata entry\b|\bcontent moderat|\btrust (?:and|&) safety\b/, 'operations'],
  [/\bdata protection\b|\bprivacy (?:counsel|officer|manager|analyst|lead)\b/, 'legal'],
  [
    /\b(?:data|machine learning|ml|ai|analytics|bi|business intelligence|deep learning|nlp|computer vision|mlops|llm|genai|applied ai) (?:\w+ )?(?:engineer|developer|architect|scientist|researcher)|\b(?:research|applied|data|decision) scientist\b|\bdata scien|\bdata analy|\bmachine learning\b/,
    'data',
  ],
  [
    /\bproduct (?:manager|owner|lead|director|management|strategy|operations|ops)\b|\b(?:head|vp|director|chief) of product\b|\bvp,? product\b|\bchief product officer\b|\bcpo\b/,
    'product',
  ],
  [/\b(?:technical|engineering) (?:program|project) manager\b/, 'engineering'],
  [
    /\bengineer(?:s|ing)?\b|\bdeveloper\b|\bprogrammer\b|\bsre\b|\bsde\b|\bswe\b|\bmember of technical staff\b|\bdev(?:sec)?ops\b|\barchitect\b|\bfull[- ]?stack\b|\bfront[- ]?end\b|\bback[- ]?end\b|\bqa\b|\bsdet\b|\bquality assurance\b|\btester\b|\bsys(?:tem|tems)? ?admin(?:istrator)?\b|\bdatabase administrator\b|\bdba\b|\bfirmware\b|\bembedded\b|\bcto\b|\btech(?:nical)? lead\b|\bsite reliability\b|\b(?:software|web|mobile|app|application|game|frontend|backend) develop|\bit (?:support|manager|administrator|specialist|technician|director|analyst|operations|helpdesk)\b|\b(?:information |cyber ?)security\b|\bsecurity (?:analyst|researcher|specialist|architect|lead|manager|officer|consultant)\b|\binfosec\b|\bpenetration test|\bnetwork (?:administrator|specialist|technician)\b|\bsalesforce (?:administrator|admin)\b|\bscrum master\b|\bsoftware (?:intern|co-?op|apprentice|trainee|graduate)\b/,
    'engineering',
  ],
  [
    /\bdesigner\b|\bux\b|\bui\b|\buser experience\b|\buser research|\b(?:creative|art) director\b|\billustrator\b|\bgraphic|\b(?:product|visual|brand|interaction|motion|content|service) design\b|\bdesign (?:lead|manager|director|head|systems?|ops|operations|researcher|intern|program)\b|\b(?:head|vp|director) of design\b|^design$/,
    'design',
  ],
  [
    /\bnurse\b|\bphysician\b|\btherapist\b|\bteacher\b|\btutor\b|\bprofessor\b|\bchef\b|\bcook\b|\bbarista\b|\bdriver\b|\belectrician\b|\bplumber\b|\bmechanic\b|\bjanitor\b|\bcleaner\b|\bcashier\b|\bpharmacist\b|\bveterinar|\bdentist\b|\bcaregiver\b|\bnanny\b|\bsecurity guard\b|\bbartender\b|\bwaiter\b|\bwaitress\b/,
    'other',
  ],
  [
    /\blegal\b|\bcounsel\b|\battorney\b|\blawyer\b|\bparalegal\b|\bsolicitor\b|\bcompliance\b|\bregulatory\b|\bprivacy\b|\bcontracts? (?:manager|specialist|administrator)\b|\bpublic policy\b|\bpolicy (?:counsel|manager|analyst|lead|director)\b|\blitigation\b|\bintellectual property\b/,
    'legal',
  ],
  [
    /\baccounting\b|\baccountant\b|\baccounts (?:payable|receivable)\b|\bfinanc|\bfp&a\b|\bcontroller\b|\btreasur|\btax\b|\baudit|\bbookkeep|\bpayroll\b|\bcfo\b|\bactuar|\bunderwrit|\binvestor relations\b|\bcredit (?:analyst|risk|controller)\b|\binvestment\b|\bbilling\b|\bcollections\b/,
    'finance',
  ],
  [
    /\btalent\b|\bhuman resources\b|\bhr\b|\bhrbp\b|\bpeople\b|\blearning (?:and|&) development\b|\bl&d\b|\btotal rewards\b|\bcompensation (?:and|&) benefits\b|\bcompensation (?:partner|analyst|manager|lead|specialist|consultant)\b|\bemployee (?:experience|relations|engagement)\b|\bworkplace experience\b|\bdiversity\b|\bdei\b/,
    'people',
  ],
  [
    /\bsupport\b|\bimplementation (?:specialist|manager|consultant)\b|\bonboarding (?:specialist|manager)\b|\bclient (?:success|services|support|experience)\b|\b(?:call|contact) cent(?:er|re)\b/,
    'support',
  ],
  [
    /\bmarketing\b|\bmarketer\b|\bmarket research\b|\bseo\b|\bsem\b|\bppc\b|\bgrowth\b|\bcontent\b|\bcopywrit|\bbrand\b|\bsocial media\b|\bcommunications\b|\bcomms\b|\bpublic relations\b|\bpr (?:manager|specialist|lead|director)\b|\bdemand gen|\bcampaign|\bcommunity\b|\blifecycle\b|\bcrm (?:manager|specialist)\b|\binfluencer\b|\bmedia buyer\b|\bpaid (?:media|social|search)\b|\beditor\b|\bjournalist\b|(?<!technical )\bwriter\b|\bevents?\b/,
    'marketing',
  ],
  [
    /\bsales\b|\baccount (?:executive|manager|director|representative)\b|\bbusiness development\b|\bbdr\b|\bsdr\b|\bpartnerships?\b|\bpartner (?:manager|development|sales)\b|\balliances\b|\bchannel\b|\bseller\b|\brevenue\b|\bgo-to-market\b|\bgtm\b|\bdeal desk\b|\bclient partner\b|\bcommercial (?:manager|director|lead)\b|\bkey account\b|\bterritory\b/,
    'sales',
  ],
  [
    /\boperations\b|\bops\b|\bchief of staff\b|\b(?:executive|personal|administrative|office|virtual) assistant\b|\badministrative\b|\badministrator\b|\boffice manager\b|\breceptionist\b|\b(?:project|program) (?:manager|coordinator)\b|\bsupply chain\b|\blogistics\b|\bprocurement\b|\bpurchasing\b|\bfacilities\b|\bstrategy\b|\bcoordinator\b|\b(?:business|general) manager\b|\bmoderator\b|\bfulfil+ment\b|\bwarehouse\b|\binventory\b|\bdispatcher\b|\bcoo\b|\bchief operating\b/,
    'operations',
  ],
  [
    /\bdata\b|\banalytics\b|\bml\b|\bai\b|\bartificial intelligence\b|\bbusiness intelligence\b|\bbi\b|\bstatistic|\bquant(?:itative)?\b|\banalyst\b|\bscientist\b/,
    'data',
  ],
  [/\bproduct\b/, 'product'],
];

function matchCategory(text: string): Category | null {
  for (const [pattern, category] of CATEGORY_RULES) {
    if (pattern.test(text)) return category;
  }
  return null;
}

/** Category from the title. The role ("Software Engineer") outranks the team after it. */
export function categoryFromTitle(title: string): Category | null {
  const lower = title.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!lower) return null;
  const role = lower.split(/\s[-–—|]\s|[,(:]/)[0]?.trim() ?? '';
  // "Senior Manager, Product Marketing": a first part that names no function falls through.
  return (role && role !== lower ? matchCategory(role) : null) ?? matchCategory(lower);
}

const INTERN =
  /\bintern(?:ship)?\b|\btrainee\b|\bapprentice(?:ship)?\b|\bworking student\b|\bwerkstudent|\bco-?op\b/i;
const LEAD =
  /\blead\b(?! gen)|\bhead\b|\bdirector\b|\bvp\b|\b[searg]vp\b|\bvice president\b|\bchief\b|\bc[etfomi]o\b|\bciso\b|\bpresident\b|\b(?:engineering|senior|group|general|sr\.?) manager\b|\bmanager of\b|\bmanaging director\b/i;
// "Staff" is a senior rung on the engineering ladder but a plain word in "Staff Accountant".
const SENIOR =
  /\bsenior\b|\bsr\b\.?|\bprincipal\b|\bdistinguished\b|(?<!\b(?:of|technical|support|office|clinical|nursing|teaching|wait|bar|kitchen|store) )\bstaff\b(?! (?:accountant|nurse|writer|attorney|auditor|assistant|member|pharmacist|physician|reporter|photographer))/i;
// "Engineer III" is senior, "Analyst I" junior; plain "II" is mid.
const SENIOR_NUMERAL = /\b(?:III|IV)\b/;
const JUNIOR_NUMERAL = /\bI\b\s*(?:$|[,(\-–])/;
const JUNIOR =
  /\bjunior\b|\bjr\b\.?|\bentry[- ]level\b|\bgraduate\b|\bnew grad\b|\bassociate\b|\bfresher\b|\bearly[- ]career\b/i;

/** Seniority from the title; `mid` when the title says nothing. */
export function seniorityFromTitle(rawTitle: string): Seniority {
  // "Executive Assistant to the CEO" is not a chief: whoever the role reports to is dropped.
  const title = rawTitle.replace(/\b(assistant|secretary|coordinator)\s+to\s+.*$/i, '$1');
  if (INTERN.test(title)) return 'intern';
  if (LEAD.test(title)) return 'lead';
  if (SENIOR.test(title) || SENIOR_NUMERAL.test(title)) return 'senior';
  if (JUNIOR.test(title) || JUNIOR_NUMERAL.test(title)) return 'junior';
  return 'mid';
}
