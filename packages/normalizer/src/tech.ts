// Tech tags: a dictionary of skills matched in the title and description.

// Each row is `Canonical|alias|alias`. The canonical name is itself an alias unless an alias
// repeats it with a marker:
//   =Alias  case-sensitive ("Rust" the language, not "rust")
//   ?Alias  case-sensitive and only in a technical context ("Go", "R", "Chef"): beside
//           another skill in a list, in brackets, or in a phrase such as "written in Go".
const SKILL_ROWS: string[] = [
  // Languages
  'JavaScript|=JS',
  'TypeScript',
  'Python',
  'Java',
  'C++|cpp',
  'C#|csharp|C Sharp',
  'C|?C',
  'Go|Golang|?Go',
  'Rust|=Rust',
  'Ruby|=Ruby',
  'PHP',
  'Swift|=Swift',
  'Kotlin',
  'Scala|=Scala',
  'R|?R|RStudio',
  'Perl',
  'Elixir|=Elixir',
  'Erlang',
  'Haskell',
  'Clojure',
  'OCaml',
  'F#',
  'Dart|?Dart',
  'Lua|=Lua',
  'Julia|?Julia',
  'Groovy',
  'Objective-C|ObjC',
  'Visual Basic|VB.NET|VBA',
  'MATLAB',
  'SAS|=SAS',
  'Solidity',
  'Zig|?Zig',
  'COBOL',
  'Fortran',
  'Bash|=Bash|bash scripting|bash scripts|shell scripting|shell scripts',
  'PowerShell',
  'SQL',
  'T-SQL|TSQL',
  'PL/SQL|PLSQL',
  'HTML|HTML5',
  'CSS|CSS3',
  'Sass|SCSS|=Sass',
  'WebAssembly|WASM',
  'GraphQL',
  'gRPC',
  'REST|=REST|RESTful|REST API|REST APIs',
  'Protobuf|Protocol Buffers',
  // Front end
  'React|=React|React.js|ReactJS',
  'React Native',
  'Next.js|NextJS',
  'Vue|Vue.js|VueJS|=Vue',
  'Nuxt|Nuxt.js',
  'Angular|AngularJS',
  'Svelte|SvelteKit',
  'Redux',
  'jQuery',
  'Tailwind CSS|Tailwind',
  'Bootstrap|=Bootstrap',
  'Webpack',
  'Vite|=Vite',
  'Storybook',
  'Three.js|ThreeJS',
  'D3.js|=D3',
  'WebGL',
  'Electron|=Electron',
  'Gatsby',
  'Ember.js|=Ember',
  'RxJS',
  'MobX',
  // Back end
  'Node.js|Node JS|?Node',
  'Express.js|Express JS',
  'NestJS|Nest.js',
  'Deno|=Deno',
  'Django',
  'Flask|=Flask',
  'FastAPI',
  'Ruby on Rails|=Rails|=RoR',
  'Spring|Spring Boot|Spring Framework|Spring MVC|Spring Cloud|?Spring',
  'Hibernate|=Hibernate',
  'Laravel',
  'Symfony',
  '.NET|dotnet|.NET Core|.NET Framework',
  'ASP.NET|ASP.NET Core',
  'Entity Framework',
  'Phoenix Framework|Phoenix LiveView',
  'Akka',
  'Celery|=Celery',
  'Sidekiq',
  'Prisma|=Prisma',
  'SQLAlchemy',
  'tRPC',
  'OpenAPI|Swagger',
  'WebSockets|WebSocket',
  'WebRTC',
  'Microservices|microservice',
  'Serverless',
  // Mobile
  'iOS|=iOS|=IOS',
  'Android',
  'SwiftUI',
  'Jetpack Compose',
  'Flutter',
  'Xamarin',
  'Ionic|=Ionic',
  'Xcode',
  'Expo|?Expo',
  // Data stores
  'PostgreSQL|Postgres',
  'MySQL',
  'MariaDB',
  'SQLite',
  'SQL Server|MSSQL|MS SQL',
  'Oracle|=Oracle',
  'MongoDB|=Mongo',
  'Redis',
  'Elasticsearch|Elastic Search',
  'OpenSearch',
  'Cassandra',
  'DynamoDB',
  'Cosmos DB',
  'Neo4j',
  'ClickHouse',
  'CockroachDB',
  'Couchbase',
  'InfluxDB',
  'TimescaleDB',
  'Memcached',
  'Firebase',
  'Firestore',
  'Supabase',
  'Solr',
  'Pinecone|?Pinecone',
  'pgvector',
  'NoSQL',
  // Data engineering and analytics
  'Snowflake|=Snowflake',
  'BigQuery',
  'Redshift',
  'Databricks',
  'Apache Spark|=Spark|PySpark',
  'Hadoop',
  'Hive|?Hive',
  'Kafka',
  'Flink',
  'Airflow',
  'dbt|=dbt|=DBT',
  'Dagster',
  'Prefect|?Prefect',
  'Fivetran',
  'Airbyte',
  'Kinesis',
  'RabbitMQ',
  'Pub/Sub|PubSub',
  'ETL|=ETL|=ELT',
  'Delta Lake',
  'Apache Iceberg',
  'Parquet',
  'Presto|=Presto',
  'Trino',
  'Informatica',
  'Talend',
  'SSIS',
  'Alteryx',
  'Tableau',
  'Power BI',
  'Looker',
  'Metabase',
  'Qlik|QlikView|Qlik Sense',
  'Excel|?Excel|Microsoft Excel|MS Excel',
  'Google Sheets',
  'Google Analytics|GA4',
  'Mixpanel',
  'Amplitude|?Amplitude',
  'Segment|?Segment',
  'SPSS',
  'Stata|=Stata',
  // Machine learning
  'Machine Learning',
  'Deep Learning',
  'NLP|=NLP|natural language processing',
  'Computer Vision',
  'LLMs|=LLM|=LLMs|large language models',
  'Generative AI|GenAI|Gen AI',
  'RAG|=RAG|retrieval-augmented generation',
  'TensorFlow',
  'PyTorch',
  'Keras',
  'scikit-learn|sklearn',
  'Pandas|=pandas|=Pandas',
  'NumPy',
  'SciPy',
  'Jupyter',
  'Hugging Face',
  'LangChain',
  'OpenCV',
  'MLflow',
  'Kubeflow',
  'SageMaker',
  'Vertex AI',
  'XGBoost',
  'CUDA',
  'MLOps',
  'Reinforcement Learning',
  'A/B Testing|AB testing',
  // Cloud and infrastructure
  'AWS|=AWS|Amazon Web Services',
  'GCP|=GCP|Google Cloud Platform|Google Cloud',
  'Azure',
  'Kubernetes|k8s',
  'Docker',
  'Terraform',
  'Ansible',
  'Pulumi',
  'CloudFormation',
  'Helm|?Helm',
  'Chef|?Chef',
  'Puppet|?Puppet',
  'Jenkins',
  'GitHub Actions',
  'GitLab CI|GitLab CI/CD',
  'CircleCI',
  'Argo CD',
  'CI/CD',
  'Git|=Git',
  'GitHub',
  'GitLab',
  'Bitbucket',
  'Linux',
  'Unix|=Unix|=UNIX',
  'Nginx',
  'Istio',
  'Envoy|?Envoy',
  'Consul|?Consul',
  'HashiCorp Vault',
  'Prometheus',
  'Grafana',
  'Datadog',
  'New Relic',
  'Splunk',
  'Kibana',
  'Logstash',
  'OpenTelemetry',
  'Sentry|=Sentry',
  'PagerDuty',
  'AWS Lambda|=Lambda',
  'EC2|=EC2',
  'S3|=S3',
  'ECS|=ECS',
  'EKS|=EKS',
  'GKE|=GKE',
  'RDS|=RDS',
  'SQS|=SQS',
  'Cloudflare',
  'Vercel',
  'Netlify',
  'Heroku',
  'OpenStack',
  'VMware',
  'DevOps',
  'SRE|=SRE|site reliability engineering',
  // Testing
  'Jest|=Jest',
  'Cypress|=Cypress',
  'Playwright',
  'Selenium',
  'Puppeteer',
  'JUnit',
  'pytest',
  'RSpec',
  'Mocha|?Mocha',
  'Appium',
  'Postman',
  'TDD|=TDD|test-driven development',
  // Build and packaging
  'npm|=npm',
  'Yarn|?Yarn',
  'pnpm',
  'Gradle',
  'Maven|=Maven',
  'Bazel',
  'CMake',
  // Security and identity
  'OAuth|OAuth2|OAuth 2.0',
  'SAML',
  'SSO|=SSO',
  'JWT|=JWT',
  'OIDC|=OIDC|OpenID Connect',
  'Okta',
  'Active Directory',
  'SIEM|=SIEM',
  'Burp Suite',
  'Snyk',
  'SonarQube',
  // Games, graphics, hardware
  'Unity|?Unity|Unity3D',
  'Unreal Engine',
  'OpenGL',
  'Vulkan|?Vulkan',
  'Blender|=Blender',
  'ROS|=ROS',
  'RTOS|=RTOS',
  'FPGA|=FPGA',
  'Verilog|SystemVerilog',
  'VHDL',
  'Embedded C',
  'Arduino',
  'Raspberry Pi',
  'AutoCAD',
  'SolidWorks',
  'Simulink',
  'LabVIEW',
  // Web3
  'Blockchain',
  'Ethereum',
  'Web3',
  // Design
  'Figma',
  'Sketch|?Sketch',
  'Adobe XD',
  'Photoshop',
  'Illustrator|=Illustrator',
  'InDesign',
  'After Effects',
  'Premiere Pro',
  'Framer|=Framer',
  'Webflow',
  'Canva|=Canva',
  'InVision',
  'Zeplin',
  // Business tools
  'Salesforce',
  'HubSpot',
  'Marketo',
  'Zendesk',
  'Intercom|=Intercom',
  'Jira',
  'Confluence|=Confluence',
  'Asana|=Asana',
  'Trello',
  'ServiceNow',
  'Workday|=Workday',
  'NetSuite',
  'SAP|=SAP',
  'QuickBooks',
  'Shopify',
  'WordPress',
  'Drupal',
  'Magento',
  'Contentful',
  'Twilio',
  'Stripe|?Stripe',
  'Braze|=Braze',
  'Mailchimp',
  'Klaviyo',
  'Google Ads',
  'Google Tag Manager',
  'SEO|=SEO',
  'SEM|=SEM',
  'Zapier',
  'Airtable',
  'Retool',
  'UiPath',
  'SharePoint',
  'Power Automate',
  'Dynamics 365',
  // Ways of working
  'Agile|=Agile',
  'Scrum|=Scrum',
  'Kanban',
];

interface Alias {
  name: string;
  /** Spellings accepted, with spaces and hyphens removed. Null = any case. */
  exact: string[] | null;
  context: boolean;
}

function aliasKey(text: string): string {
  return text.toLowerCase().replace(/[\s-]+/g, '');
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

const ALIASES = new Map<string, Alias>();
const SOURCES: string[] = [];

for (const row of SKILL_ROWS) {
  const [name = '', ...rest] = row.split('|');
  const plain = rest.map((a) => a.replace(/^[=?]/, ''));
  const all = plain.some((a) => aliasKey(a) === aliasKey(name)) ? rest : [name, ...rest];
  for (const raw of all) {
    const context = raw.startsWith('?');
    const exact = context || raw.startsWith('=');
    const text = exact ? raw.slice(1) : raw;
    const key = aliasKey(text);
    const spelling = text.replace(/[\s-]+/g, '');
    const known = ALIASES.get(key);
    if (known) {
      // A second exact spelling of the same alias: "Unix" and "UNIX".
      if (exact && known.exact && known.name === name) known.exact.push(spelling);
      continue;
    }
    ALIASES.set(key, { name, exact: exact ? [spelling] : null, context });
    // "React Native", "React-Native" and "ReactNative" are one skill.
    SOURCES.push(
      text
        .split(/[\s-]+/)
        .map(escapeRegex)
        .join('[\\s-]?'),
    );
  }
}
SOURCES.sort((a, b) => b.length - a.length);

// A skill starts and ends where a word would, except that "+", "#" and "." belong to names
// such as C++, C# and .NET: "Java" must not match inside "JavaScript" nor "C" inside "C++".
const BEFORE = String.raw`(?<![A-Za-z0-9_+#@])(?<![A-Za-z0-9]\.)`;
const AFTER = String.raw`(?![A-Za-z0-9_+#]|\.[A-Za-z0-9])`;
const ALTERNATION = SOURCES.join('|');
const SKILL = new RegExp(`${BEFORE}(?:${ALTERNATION})${AFTER}`, 'gi');
const SKILL_AT_START = new RegExp(`^(?:${ALTERNATION})${AFTER}`, 'i');
const SKILL_AT_END = new RegExp(`${BEFORE}(?:${ALTERNATION})$`, 'i');

const LIST_BEFORE = /(?:,|\/|&|\+|\band|\bor)\s*$/i;
const LIST_AFTER = /^\s*(?:,|\/|&|\+|and\b|or\b)\s*(?:and\s+|or\s+)?/i;
const PHRASE_BEFORE =
  /\b(?:in|with|using|written in|know(?:s|ing|ledge of)?|learn(?:ing)?|writ(?:e|ing))\s+$/i;
const PHRASE_AFTER =
  /^\s+(?:developers?|engineers?|programming|programmers?|language|lang|services?|microservices|backend|back-end|codebase|code|experience|expertise|proficiency|skills?|sdk|runtime|modules?|packages?|scripts?|scripting|recipes|cookbooks|charts?|manifests?|spreadsheets?|models?|formulas|macros|pivot|engine|shaders?|boot|framework|apps?)\b/i;
// What follows the everyday meaning: "go to market", "excel at", "Spring 2026".
const PLAIN_AFTER =
  /^\s+(?:to|above|beyond|live|ahead|on|for|through|into|back|at|out|up|20\d\d|semester|term|cohort|internship)\b/i;

/** Whether a word such as "Go" or "R" at this spot is used as the name of a technology. */
function inTechContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 48), start);
  const after = text.slice(end, end + 48);
  if (/^[-&'’]/.test(after) || /^\s?&/.test(after)) return false; // "R&D", "Go-to-market"
  if (/\($/.test(before) && /^\)/.test(after)) return true;
  if (PLAIN_AFTER.test(after)) return false;

  const listAfter = LIST_AFTER.exec(after);
  if (listAfter && SKILL_AT_START.test(after.slice(listAfter[0].length))) return true;
  const listBefore = LIST_BEFORE.exec(before);
  if (listBefore && SKILL_AT_END.test(before.slice(0, listBefore.index).trimEnd())) return true;
  // "Java Spring", "Python Go": skills named side by side.
  if (/\S $/.test(before) && SKILL_AT_END.test(before.trimEnd())) return true;

  return PHRASE_AFTER.test(after) || PHRASE_BEFORE.test(before);
}

function lookup(match: string): Alias | undefined {
  return ALIASES.get(aliasKey(match));
}

function scan(
  text: string,
  weight: number,
  score: Map<string, number>,
  first: Map<string, number>,
  offset: number,
): void {
  for (const m of text.matchAll(SKILL)) {
    const alias = lookup(m[0]);
    if (!alias) continue;
    if (alias.exact && !alias.exact.includes(m[0].replace(/[\s-]+/g, ''))) continue;
    if (alias.context && !inTechContext(text, m.index, m.index + m[0].length)) continue;
    score.set(alias.name, (score.get(alias.name) ?? 0) + weight);
    if (!first.has(alias.name)) first.set(alias.name, offset + m.index);
  }
}

export const MAX_TECH_TAGS = 15;
/** A skill in the title says more about the job than one in the body. */
const TITLE_WEIGHT = 3;

/**
 * Canonical skill names found in the title and description, most-mentioned first (a title
 * mention counts three times), at most 15. `sourceTags` are tags the source supplied; the
 * ones the dictionary knows are counted like a title mention.
 */
export function extractTechTags(
  title: string,
  descriptionText: string,
  sourceTags: string[] = [],
): string[] {
  const score = new Map<string, number>();
  const first = new Map<string, number>();
  scan(title, TITLE_WEIGHT, score, first, 0);
  scan(descriptionText, 1, score, first, title.length + 1);
  for (const tag of sourceTags) {
    const alias = lookup(tag.trim());
    if (!alias) continue;
    score.set(alias.name, (score.get(alias.name) ?? 0) + TITLE_WEIGHT);
    if (!first.has(alias.name)) first.set(alias.name, 0);
  }
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || (first.get(a[0]) ?? 0) - (first.get(b[0]) ?? 0))
    .slice(0, MAX_TECH_TAGS)
    .map(([name]) => name);
}
