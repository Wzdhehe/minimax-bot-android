// SPDX-License-Identifier: AGPL-3.0-only
// Linux integration only. Inputs are official 787f87af8420e55fb7f3c51e254db696e6eb3ab2
// files, independent of the Android product pin. No account, network or real profiles.
import { probeSchema, probeRoot, probeIngress } from './bunny-probe-parts.mjs';
import { createDispatchFixture } from './bunny-dispatch-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createBunnyStoreSession } from '../../runtime/minimax-bot-host/bunny-store-session.mjs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [, script, library, wrapper, source, mode] = process.argv;
const here = fileURLToPath(new URL('.', import.meta.url));
const host = resolve(here, '../../runtime/minimax-bot-host');
const inputs = {
  'bunny-store-open.ts': '9efd3f545268b2a94b74a0e8a217ad2d7f4eb2994d72eedbe329f4aa7bac2df3',
  'client.ts': 'afce25e8e2dfa70bbdb60b43c0f6409d43d9380bf9ea42d7040884e3aeaccabf',
  'bunny-store.ts': '1a2699f337446927a07286fd97c7d08353171607e60171905c3d7a62e311c5a3',
  'schema/bunny-store.ts': '6a9abde51092e09fa53ab54236c3d156f96ef6c73ff16963ed4a4e742e6a895a',
  'migrate.ts': '71a8ba538e3a48070d5e3ffcb90e7bc5377c4703fd75cd62768cf487300cf15e',
  'bunny-store-migrations.ts': '6b122eb0f1bee03ed1fecea5492bbf3cf3752bec96b819cc0b93b00fd0ccd5b1',
  'workline.service.ts': 'd44e7ae83e4323d5fdefe7a9af71b968d1da99fdacf3de2049b1374111c7221c',
  'bunny-config.ts': '2fd8a002ede0a28719abc19b5524e48ca2dd27b585324b522fd4d6b058fe5095',
};

const libraryInputs = {
  'rollout-bucket.ts': '35935cdb22c9fec567e7e7e100039137d6a7775beee35d6d1ab6f602d96b3357',
  'bunny-assignment-purpose.ts': '4e36c9e3149d838fed32c56d09ebdeafd898473455eab22e4fdfb4b4e2566b13',
  'bunny-task-report.ts': '156dfe69927e51f1863b16a69753933c2932f1e5e4db05afcdbb20308241f422',
  'bunny-links.ts': 'a80dd2986c7e5900acd3dcf0d77f71498035082929fcf74b52c0a8f36f015826',
  'asset-markup/markdown-protected.ts': 'b8aafe6ab2be8316ff878cfb7bd8e8fa3e19e008568a707882af0ce4b9561457',
  'agent-coordination.ts': 'b626573accba6be12cc31f1ee20b860c8acaf0a5ebacf32893bbcd0b997bc5e0',
  'infra/db/schema/usage.ts': '0a2bf7016ec9f969078e2972c629aed03b84abb13e697000190005e8acf0b067',
  'infra/db/schema/session-resources.ts': '227eec76951ef27ebbc4352a3e1de5faf7d6ede2ceb4d15bf628cb1812dcf9e5',
  'infra/db/write-transaction.ts': '30b4223305a7dff8971e54b2ff062d774d778dd8a2b210f19eec2193288698a2',
  'service/session-system/messages/conversation-message-mapper.ts': '13f6a4f687289bf731f187a7cd5aa9b2319b840347e025ac470a85f3bbdbe303',
  'service/session-system/messages/display-binary-sanitizer.ts': '8a205e06e7912ca6152c6e724d10acf19146bd46804c633deb0ca71ae05dd2b6',
  'service/session-system/messages/repo/codec.ts': 'b5be36257783dba1a06af88d794c95e49c7569473919884958f15bbf78f36307',
  'service/session-system/messages/repo/contract.ts': '062ae52445ad3f71434120059f0c16fe1f1f8e1808861b279a815702cd299161',
  'service/session-system/messages/repo/drizzle.ts': '1ffcae656d404a7e428b0b5e36d3eeaa81a9612582ae2b6a425b1d93f0c50f83',
  'service/session-system/messages/repo/readiness.ts': '510f181aa8ebffe8383b2e565595e7ff732c9dc040b0131e997355ff45adbe39',
  'service/session-system/messages/repo/source-projection.ts': '90f9dd64209c4f68c9e5d66ca1378c3cfaa24becb949e8f9e2e6ddba20bebe7e',
  'service/session-system/messages/repo/turn-start.ts': 'bd8f516854527fd227f0da57f2137c58390d903cd6e1cf330334dc68bcd5ce20',
  'service/session-system/messages/repo/write-observers.ts': '4e565cc61b7d8a4f12594f87a6f6d7b3e67495f65ce62852cef83d7b51f55ffa',
  'service/session-system/queue/dispatch-capability.ts': 'ca1c627a6e5ac1b1c2c8230aedbabbf46e93b6cc60687301fc83a3c2e463595d',
  'service/session-system/queue/turn-priority-fence.ts': '73de535637b273b988d7f001f8ec8080f8373dcae69a1555fecede3b5bce0bd5',
  'service/turn-system/persistence/pending-settlement-recovery.ts': 'b077a9cddff81131a173af81cb9a45160034f86cff50c89e9286e07e3fde06ed',
  'service/turn-system/persistence/plugin-hook-session.repository.ts': 'afbed51159f3b6333ffb2b9b646d14d95f2c5d106d9eb5756905353b3a6d6a30',
  'service/turn-system/persistence/turn-ingress-persistence.ts': 'f636a20c8092bfc4524ad522de42d5ba362e33b8495716e939461a5c51056c4e',
  'service/turn-system/persistence/turn-lease-recovery.ts': '0ec9cc9384438779fd9eb281031a267494dfb720aaa2b0318d40d26323e79bd5',
  'service/turn-system/persistence/turn.repository.ts': '27c2f09cd3448b64930225d91a894c401da961287686d4e87d004f8694652528',
  'service/turn-system/queue.dispatcher.ts': 'ee02f0ee95968f2644e258839fb4bf658dab2ceb5175ceab50bcdb95e6ddd540',
  'conversation-contract/index.ts': 'd0997452bdd71c743f5efea44681633c29316d49cb0d45a3bb295f24e79c11d8',
  'conversation-contract/process-local.ts': '447b464e94ed257e911206ef56c3a46e5cade5be0f750128c4174e30fad17a5a',
  'infra/db/schema/queue.ts': '1d9c335a126a1d7f52225176d504e409d714e1f8aeb56aff9d055194740f2828',
  'service/session-system/queue/committed-service.ts': 'bdcbb8d6086ad9e910be261e068598b3bc9e95b75f08c7fbc6b2e750aff40b69',
  'service/session-system/queue/policy.ts': 'dc61c350fa3c1fe5a0476be8b42da1534dfc639f794a8bc328ce98919ab92890',
  'service/session-system/queue/repo/codec.ts': '36220f26c7545ebb888c34f90032073d0e966dd2a5edefdd4fe73a4f6e7a0c18',
  'service/session-system/queue/repo/contract.ts': '1b7815a2cfb808a75354eaa6537d6e27969b0956dfb6d8938a6c1c4fa19f4a9f',
  'service/session-system/queue/repo/drizzle.ts': '2fdba8c52c007038291b4dbf00b8f91635d72828dbf5abca76ae6655b5573da7',
  'service/session-system/queue/repo/enqueue-batch.ts': 'e5d73fb6bceb3dbdef830e3c30410e8ae9e92b73a3ee34f0d9b13ac96d233882',
  'service/session-system/queue/repo/policy.ts': 'cd31b532b9939c7fcd9bdc0a38a5fb67d38975f3f909cc2b61dd03fda1ff7a43',
  'service/session-system/queue/repo/readiness.ts': 'c40027f0c47c579f7fbd99cae355d44bed077fee17d69d8d44d4eb287e92c224',
  'service/session-system/queue/routing.ts': 'e1e9a23852dad8a08c4f6b474c0e6008fb79053bafea128ee8b32593485faefa',
  'service/session-system/queue/service.ts': '32c0865dbad794f0479997dbbce71ba68d851cf8806c536bccffb9a1a26c1f66',
  'service/session-system/queue/types.ts': '3d224dcd47b73cefd444731a2ff2935220344d470c9d49e651b387f9cd769212',
  'service/session-system/shared/user-message-id.ts': '7abd48b22a1c9039c4cd27ab469a5907d8e066cab7bfe14873443e260e82da7f',
  'service/turn-system/queued-turn-completion.ts': 'd5d13a89440b77ae582c92a7e9724b68c184afe63277bc8d0650b9e17cee28de',
  'service/turn-system/turn-submission.service.ts': '904df4264bcf83ce2a90b8b9badb13e518907c6475164c36af4c65d371d359bb',
  'service/v1-conversation-compat/v1-compatible-turn-submission.service.ts': '3287857e2630081633eb2bdc618824d887a3c48a4326ee9ca712b584dfe4dba8',
  'service/v1-conversation-compat/v1-conversation-compat.ts': '99cc8396e4c01d9d4ee903c5693dfffa6fad7dbf2e7b6b12646afb94c785b0e3',
  'infra/db/schema/turn.ts': '23841d589c4d3f2da8d626a58de8ae7dd5a23a5cee547c47e3fec78644c83457',
  'service/session-system/sessions/repo/drizzle/interaction-mode.ts': 'bed7ee43cf84753bfb3b0593178a3e319f660ffdcbe3116fe7725b7b06784ee6',
  'application/session/root-application.ts': 'b63d754982953f3de854529bdb553859601c92b0a903bfe2028d9fe925dffd3e',
  'infra/db/schema/projects.ts': 'd8d1aab9b22f8a55e0ee7292640614bc5e7d5bea8d8d4dd95886b1fc9560a349',
  'service/agent/errors.ts': 'b472995dfd80d6fa46ebe8ceee2de1fffeed284d2be57a02b2d5e511e2ea344e',
  'service/session-system/projects/repo/activity.ts': '43fc97576dde6cd36491e4551de5251909851ab444a3459125b990777e85c302',
  'service/session-system/projects/sidebar/predicate.ts': '33015689900faf767d429e60571347424ffb7e1dd853ee297b8006e6cabd4490',
  'service/session-system/sessions/agent-name.ts': 'a25ffeff2646990c4c238a82be3f493c09fc3f9cb00f994158392aad385bdf0d',
  'service/session-system/sessions/errors.ts': '195d7f2e99f373197ac17e29cc4fe56f8f35b4bca26bb7f6e3c52ee9d7044f64',
  'service/session-system/sessions/lifecycle/backfill-diagnostics.ts': '28ccb8a08d073f386af93ceb1a8f062b110bdc8ad55a6ab507687ea726fbe263',
  'service/session-system/sessions/lifecycle/record-service-fields.ts': '12a0271e1414960b3c580d35068889c6a5ea9855bc3c74285bce7b1c5e77d4e9',
  'service/session-system/sessions/lifecycle/record-service.ts': 'c3d95d24f084dcdd59f81ca8851065320ea0bc66a83d7beecedb4014252c9dd8',
  'service/session-system/sessions/memory-policy.ts': '86d95f070cc1032c61e85b763e2465b86d1268da05cae2be826ec70bbb4e3979',
  'service/session-system/sessions/repo/agent-binding.ts': '636226eae6c75d5badf439b1d6fc143f220f0b7eeaa51abe9fa88fd7f9f713a3',
  'service/session-system/sessions/repo/agent-name-predicate.ts': 'eb7454254d75781e9d716c617c4fe4ff19f3596ebbb6df93a4155a3111b94fb7',
  'service/session-system/sessions/repo/agent-state.ts': 'c359a2ba38e574753c3478346156fd17d115499bac4096d056d2c0e5b8214648',
  'service/session-system/sessions/repo/contract.ts': 'bb13cb4de9a871d84157cf64db8ffbe5ee65691e22a0726e1f92db182c40ff2a',
  'service/session-system/sessions/repo/drizzle.ts': 'd53aac9b21acc83447e33614af30365a92fb2e02523101a78be901b1a4330e90',
  'service/session-system/sessions/repo/drizzle/codec.ts': '5f2c4bf8d52e4a4891d2e87ab0e0c37ad8e0b9dba90941df4d44cd676975ac1c',
  'service/session-system/sessions/repo/drizzle/list-predicates.ts': '32020ad967ea35c35f81165000b465d3b3e63c657c823de9f854e02e6dba07a3',
  'service/session-system/sessions/repo/drizzle/model-update.ts': '183173a63eced81d27cfda9ea9df05a852e377a3120dd5b7e0aa71a3dbed76f1',
  'service/session-system/sessions/repo/drizzle/normalization.ts': 'a6a8df24957b3d64c04db95c5fe7bd171e58637a68d5ca22fd5c6ce01c42a27b',
  'service/session-system/sessions/repo/drizzle/project-relist.ts': 'ced1b3cb17caf2f86d3af26bf3c5b8f818db46dbc08bf1e5b3bbdbd378fe1656',
  'service/session-system/sessions/repo/drizzle/record-create.ts': 'b44d813b818ca7844905745802124881796620d4140669e9ed697a4bea8c6bef',
  'service/session-system/sessions/repo/drizzle/workspace-rebind.ts': 'b8e5e1061e6553c07e25865b04609d9909175a0a4acc5524b893af27bbc50e1d',
  'service/session-system/sessions/repo/filters.ts': 'e476d7805c3a36fb97fc8eab60450fb94046d243a5f4a60a7a8ed20dde7a24f1',
  'service/session-system/sessions/repo/pagination.ts': '2df28c0773b25179a571d152fc8cc319ef10a764a5989a3a6ba59ef39aff7bff',
  'service/session-system/sessions/repo/search.ts': '8ef7970e191e7166471457cc5ac8aa1df18ef6789f6e17b6fef9372f83c2a497',
  'service/session-system/sessions/root/archived-root-title.ts': 'f09d398612799a834f1ca644120dff95ab6d69bef5be11246681a378268bdcbe',
  'service/session-system/sessions/root/root-invariant-service.ts': '17b5488884eba3d982aadc96c7f5a5ce336c17d5689b86c86f4559022c2a7430',
  'service/session-system/sessions/support/tool-call-mode.ts': '19812efc41b7f85d5e42fc5c5e3b3141e47f74fde670cfcdd5c0804ca04067db',
  'service/session-system/shared/internal-default-roots.ts': 'a5293236b33ae537ea968bdeaf4b57b19d761f00421f5f4629d12127b22258f6',
  'service/session-system/shared/path-normalization.ts': '00fc2da4c6b8ced32f3c2b1dcec69382a614036169f69d5b8e09000278921594',
  'service/session-system/shared/project-list-position.ts': '80d774802cac139527e194ccc4c432a52754360b0b9a9dc3f8ffc5ee4156090e',
  'service/session-system/shared/project-removal.ts': '63d0b86dc1d705ee2fc111ed56a8156f413ca4190f9507c9ad89509e6ba445ab',
  'service/session-system/shared/project-workspace.ts': 'da1c246f50ab0d5661ff726c5ef25a5712065882bc39d099129df6e0a7589a68',
  'service/session-system/shared/workspace.ts': '635fd27f9bbd8289d136fdf727126b759278a697f509293e47756195ad1f7c07',
  'service/session-system/shared/worktree-path.ts': '21dd53b50ce57407ae7fe8a61c04a1736b70d71e71fde41a2c5ed6523fcc7d32',
  'service/bunny/contracts.ts': '2e9c78686e8f8ce79f8fb18a0e3590f96d65fac46a975b8af39ebe15d61982a9',
  'service/bunny/orchestration/bunny.service.ts': 'e978f83a199e6775d5656b720ef71d7175e3e0b0af769feb53a18b48c9eada43',
  'service/bunny/memory/disk-layout.ts': '7111c56758b99ac2e7c64747f4438ed98a4d5a6b630d755a7dfb8cf430aaa098',
  'service/bunny/initialize.ts': 'bad1f326f2421911d79d13d6b328cc3200184d5c8440e9b1718daa84f472b299',
  'infra/db/schema/messages.ts': '286e52acd03b44f1e789b58b4b365985f21b4538472e8ee5a38fbbf615cd6eb5',
  'infra/db/schema/sessions.ts': '158780a5a08a7b745097129b4f7166ea4417848c53a2307a4582267d4105dcf1',
  'infra/file/jsonl.ts': 'b306ee98d7f2a8a698eeb5bea1ac3831d8136b9012222e0594d853177c258c99',
  'infra/util/keyed-operation-queue.ts': '9696101a78a9e6e21196648610b0e89bafa4782a3591408fe8ef8ffdacf9b164',
  'service/session-system/assignment-tasks/index.ts': 'c570d61d99b028596da18ed94f82f6f468b12d6a1d1e76a9a9adf53670b301f8',
  'service/session-system/assignment-tasks/repo/assigned-by-bunny.ts': 'b04b132856de659465f8a2b7ca4d2f241126f0d9f42947ffb99b2d766b1654f2',
  'service/session-system/assignment-tasks/repo/contract.ts': '3c00a85f0d70ec39cfd33d2c3d797a81f4d985da46243a99dc7dba67761dd38e',
  'service/session-system/assignment-tasks/repo/codec.ts': '5b60af1588b6a3653729296450cb09b8d6e7b5b5b286b54545644ee03b1e5476',
  'service/session-system/assignment-tasks/repo/drizzle.ts': 'c708eed6b0e0a104374865d5ee2ec3bf3ce42059ffed4869f60c5f7e8bec5b09',
  'service/session-system/assignment-tasks/repo/events.ts': 'ae89f4600398bfe78787cd0c7ad7c420d3f214bfec51f81c1b5a3cec77e5b74d',
  'service/session-system/assignment-tasks/repo/transitions.ts': '32ecc6e01995c95f798c55694dc5c6cee88b667513a964d095fb8e922c7d5096',
  'service/session-system/assignment-tasks/repo/ownership.ts': '3b7b25b9564f159c017b4d32271ee9b7995e3c3568c464fc5d62f5ad343309eb',
  'service/session-system/assignment-tasks/repo/assigner-tasks.ts': '17e0482cb6e3b0678cdf9cf191f8c6cca7c81bedbf0e4bf7b23f51fb30e887a4',
  'service/session-system/assignment-tasks/repo/verdict.ts': '9a46ef0e033e278b2ff796c899b5f113453505bca6dd9ad5608d0cd12ee0ec34',
  'service/session-system/assignment-tasks/repo/verdict-storage.ts': '168c1766e30e9cc9ef7956498e52879dfa5fba926bf0d36cab05de991981327a',
  'service/coordinator-text/contracts.ts': '17d2e9277accfb3120e910984fc3243ebb93825f692e700bf7860c2ce2310c4e',
  'service/coordinator-text/initialize.ts': '2ceb9937964ccb041cc9cd3d357261fac68662644694052ab63c136e4dab6329',
  'service/coordinator-text/state-block.ts': '1f910991764b35e5de3c22a6c171c07656cac3090059b3a229066b0ae83d6c08',
  'service/coordinator-text/events.ts': '58e6113bcea6033f1b4bca1eda02d1641c1a10924069e8e7147c436aff031586',
  'service/coordinator-text/task-session.ts': '409a214f7e35067e911f006b251e19fb659ff39592602e8e8643af49225197c1',
  'service/session-system/files/index-policy.ts': 'cbb42dda94537a813e5ebbf2d65cb83b1549e11b024b28e1e7c944ce3d58e417',
  'service/session-system/files/library/errors.ts': '856431aa6a5680918675ec713927cd7bacdfd2c96e308aeab12cfbd6b79cbc05',
  'service/session-system/files/library/imports.ts': '63701eba6fe6cc0d7aeec86a7c32dde2798a6a53116a7996ff1cbf5e8804bfa0',
  'service/session-system/files/library/paths.ts': 'ee519c61aebdf3b20d7c0c3649b941d3a6ebe61f751266a475998965c161a355',
  'service/session-system/files/library/service.ts': '74c761865d8e9f5c86d989699de3d8561398085bd73f20bc00b7965b6b41cede',
  'service/session-system/files/library/space-context.ts': 'fdf87efc82c939bef4705fdd0baeef149b6ebf5d9c46498967c6a589ba2d90a9',
  'service/session-system/files/library/space-directory.ts': '5cb599b602d0bf9bfdd4fd9c0e1b111c2ada0b8d4cab035725728d9a6c590048',
  'service/session-system/files/library/space-meta.ts': '7f6bba4cb3ec0e8d2b14ad565cc2de8b04b4d34f8a5da6943ffdb66990f15f27',
  'service/session-system/files/library/validation.ts': 'cf07c313be4008b1c1991594ca63298f1de6ab9d213fcc937fedd7f802356d24',
  'service/session-system/files/repo/artifact-catalog.ts': '2560117714e8a763a21ebff16341416b1f101228e7b1382e300eba556873d7da',
};

function inputPath(name) {
  if (['rollout-bucket.ts', 'bunny-assignment-purpose.ts', 'bunny-task-report.ts', 'bunny-links.ts', 'agent-coordination.ts'].includes(name)) return 'packages/shared/src/' + name;
  if (name.startsWith('asset-markup/')) return 'packages/shared/src/' + name;
  if (name.startsWith('conversation-contract/')) return 'packages/agent-modules/conversation-contract/src/' + name.slice('conversation-contract/'.length);
  if (name === 'bunny-config.ts') return 'packages/config/src/' + name;
  const base = 'packages/local-runtime-v2/src/';
  if (name === 'workline.service.ts') return base + 'service/bunny/orchestration/' + name;
  return base + (Object.hasOwn(inputs, name) ? 'infra/db/' : '') + name;
}

async function build(dir) {
  const esbuild = await import('../model-sdk-probe/node_modules/esbuild/lib/main.js');
  assert.equal(esbuild.version, '0.28.2');
  const deps = resolve(here, '../mobile-runtime-bundle/node_modules');
  assert.equal(JSON.parse(fs.readFileSync(join(deps, 'drizzle-orm/package.json'))).version, '0.45.2');
  // Only verified files enter the scratch source tree. Stub unrelated app
  // logging and metrics; policy must receive an explicit resolution context.
  for (const [name, sha] of Object.entries({ ...inputs, ...libraryInputs })) {
    const bytes = fs.readFileSync(join(source, inputPath(name)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'unreviewed input: ' + name);
    fs.mkdirSync(dirname(join(dir, name)), { recursive: true });
    fs.writeFileSync(join(dir, name), bytes, { flag: 'wx' });
  }
  const settings = { bundle: true, platform: 'node', format: 'esm', target: 'node24', nodePaths: [deps],
    banner: { js: "import {createRequire as originalRequire} from 'node:module';const require=originalRequire(import.meta.url);" } };
  await esbuild.build({ ...settings, entryPoints: [join(host, 'mobile-filesystem.mjs')], outfile: join(dir, 'fs.mjs') });
  const refused = "()=>{throw Error('unexpected_default')}";
  const fixtures = new Map([
    ['@mavis/shared/local-runtime-paths', "export const BUNNY_DATABASE_RELATIVE_PATH='bunny/data/bunny.sqlite';export const resolveBunnyHomeDir=root=>root+'/bunny'"],
    ['../logging/logger.js', 'export const logger={error(){},warn(){}}'],
    ['../logging/metrics.js', 'export function incrementMetric(){}'],
    ['./config.js', 'export const currentBetaResolutionContext=' + refused + ', getRuntimeBuildEnv=' + refused],
    ['@mavis/shared/agent-avatar', "export const BUNNY_AGENT_NAME='bunny'"],
    ['@mavis/shared/asset-markup', 'export const isHttpUrl=' + refused],
    ['@mavis/shared/hard-link-support', 'export class HardLinkUnsupportedError extends Error {}'],
    ['../../../../infra/logging/logger.js', 'export const logger={warn(){},error(){},info(){}}'],
    ['../../../write-review/index.js', 'export class WriteReviewBlockedError extends Error {}'],
    ['../../sessions/lifecycle/orphan-sweep.js', 'export const createMainSessionIndex=' + refused + ',sweepSessionOrphans=' + refused],
    ['../../../coordinator-text/index.js', "export { REVIEW_STOPPED, VERDICT_REVIEW_GAVE_UP } from './service/coordinator-text/events.ts';" +
      "export const SPACE_CONTEXT_SUMMARY_TAG='invalid'," +
      ['spaceContextConflict','spaceContextLockedSectionChanged','spaceContextRevisionEcho','spaceContextTidyDidNotShrink','spaceContextTooLong']
        .map(name => name + '=' + refused).join(',')],
    ['../reset/bunny-backups.js', "export const BUNNY_DATABASE_BACKUP_NAME='unused',BUNNY_HOME_BACKUP_NAME='unused'," +
      ['createBackupDir','listBackups','readBackup','writeBackupFiles'].map(name => name + '=' + refused).join(',')],
    ['../session-system/index.js', 'export {QueueServiceError} from "./service/session-system/queue/service.ts";' +
      'export {createUserMessageId} from "./service/session-system/shared/user-message-id.ts";' +
      'export {sanitizeDisplayAttachment,isInlineDisplayDataUrl} from "./service/session-system/messages/display-binary-sanitizer.ts";' +
      'export {toConversationCommittedMessage} from "./service/session-system/messages/conversation-message-mapper.ts"'],
    ['@mavis/agent-core/protocol/agent-message', 'export const MsgType={}'],
    ['@mavis/agent-core/event-bridge', 'export const isInlineBinaryContentBlock=' + refused + ',sanitizeWireToolCallResultData=' + refused],
    ['../asset-index.js', 'export function replaceMessageAssets(){}'],
    ['../turn-system/index.js', 'export const parseBackgroundTaskDeliveryOrigin=' + refused],
    ['../../../content-safety/index.js', 'export const isInputSafetyDecision=' + refused],
    ['@mavis/harness', 'export const parseBackgroundTaskDeliveryOrigin=' + refused],
    ['./agent-host/index.js', 'export const queueModelFromAgentHost=model=>{if(model!==undefined)throw Error("unexpected_model")},agentHostModelFromQueue=queueModelFromAgentHost'],
    ['./execution/message-query-authorship.js', 'export const resolveGenuineUserQueryText=' + refused],
    ['../session-clio/index.js', 'export const sessionClioQueuedQueryId=' + refused],
    ['@mavis/config/data-dir', "export const NEW_DATA_DIR_BASENAME='.minimax',LEGACY_DATA_DIR_BASENAME='.mavis'"],
    ['../../../../agent-shell/index.js', 'export const parseResolvedAgentShell=' + refused + ',parseAgentShellPreference=' + refused],
    ['../../messages/repo/search-match.js', 'export const latestMessageMatch=' + refused +
      ',messageSnippet=' + refused + ',sessionHasMessageMatch=' + refused],
    ['application/errors', 'export class AppError extends Error {}'],
    ['../events.js', 'export const publishBestEffort=' + refused],
    ['./wire.js', 'export const toSessionInfoView=' + refused],
    ['better-sqlite3', "export default class {constructor(){throw Error('ungranted_sqlite')}}"],
  ]);
  await esbuild.build({ ...settings, outfile: join(dir, 'store.mjs'),
    stdin: { resolveDir: dir, contents: [
      'export * from "./bunny-store-open.ts"', 'export * from "./bunny-store.ts"',
      'export {ArtifactLibraryService} from "./service/session-system/files/library/service.ts"',
      'export {initializeBunny} from "./service/bunny/initialize.ts"',
      'export {DatabaseClient} from "./client.ts"',
      'export {queueItems,queuePauses,queueRowMigrations} from "./infra/db/schema/queue.ts"',
      'export {sessionLocks,turnIngress,turnIngressSequences,turnIngressClientRequests} from "./infra/db/schema/turn.ts"',
      'export {createQueueDispatcher} from "./service/turn-system/queue.dispatcher.ts"',
      'export {createTurnRepository} from "./service/turn-system/persistence/turn.repository.ts"',
      'export {createQueueDispatchCapability} from "./service/session-system/queue/dispatch-capability.ts"',
      'export {createQueueTurnAdmissionPriorityFence} from "./service/session-system/queue/turn-priority-fence.ts"',
      'export {createQueueRepository} from "./service/session-system/queue/repo/drizzle.ts"',
      'export {QueueService} from "./service/session-system/queue/service.ts"',
      'export {CommittedQueueService} from "./service/session-system/queue/committed-service.ts"',
      'export {createTurnSubmissionService} from "./service/turn-system/turn-submission.service.ts"',
      'export {createQueuedTurnCompletionRegistry} from "./service/turn-system/queued-turn-completion.ts"',
      'export {createV1CompatibleTurnSubmission} from "./service/v1-conversation-compat/v1-compatible-turn-submission.service.ts"',
      'export {V1ConversationCompatibilityService} from "./service/v1-conversation-compat/v1-conversation-compat.ts"',
      'export {SessionRootApplication} from "./application/session/root-application.ts"',
      'export {RootSessionInvariantService} from "./service/session-system/sessions/root/root-invariant-service.ts"',
      'export {SessionRecordService} from "./service/session-system/sessions/lifecycle/record-service.ts"',
      'export {createSessionRepository} from "./service/session-system/sessions/repo/drizzle.ts"',
      'export {projects} from "./infra/db/schema/projects.ts"',
      'export {sessions,sessionSideChats,sessionAgentState,sessionFtsKeys} from "./infra/db/schema/sessions.ts"',
      'export {createMessageRepository} from "./service/session-system/messages/repo/drizzle.ts"',
      'export {legacyMessages,messageRowMigrations,messageRows,sessionAssets,sessionAssetIndexState} from "./infra/db/schema/messages.ts"',
      'export {getTableConfig} from "drizzle-orm/sqlite-core"',
      'export {BunnyWorklineService,readBunnyWorklines} from "./workline.service.ts"',
      'export * from "./bunny-config.ts"', 'export {bunnySpaces} from "./schema/bunny-store.ts"',
      'export {bunnyAssignmentTasks,bunnyAssignmentTaskEvents,bunnySpaceSessions} from "./schema/bunny-store.ts"',
      'export {createAssignmentTaskRepository} from "./service/session-system/assignment-tasks/repo/drizzle.ts"',
      'export {createBunnyAssignmentPurpose,parseBunnyAssignmentPurpose,BUNNY_ASSIGNMENT_PURPOSE_PREFIX} from "./bunny-assignment-purpose.ts"',
      'export {renderTaskFirstMessage,missingTaskAttachments,renderExecutionReminder} from "./service/coordinator-text/task-session.ts"',
      'export {renderTaskReport,REVIEW_STOPPED,VERDICT_REVIEW_GAVE_UP} from "./service/coordinator-text/events.ts"',
      'export {tokenUsage} from "./infra/db/schema/usage.ts"',
      'export {bindRuntimeSqlite} from ' + JSON.stringify(join(host, 'runtime-sqlite-binding.mjs')),
    ].join(';') },
    plugins: [{ name: 'reviewed-store', setup(b) {
      b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        if (path === '../../../infra/db/schema/bunny-store.js' && importer === join(dir, 'workline.service.ts')) {
          return { path: join(dir, 'schema/bunny-store.ts') };
        }
        if (path.endsWith('/infra/db/bunny-store.js')) return { path: join(dir, 'bunny-store.ts') };
        if (path.endsWith('/infra/db/schema/bunny-store.js')) return { path: join(dir, 'schema/bunny-store.ts') };
        if (path === '@mavis/shared/rollout-bucket') return { path: join(dir, 'rollout-bucket.ts') };
        if (path === '@mavis/shared/bunny-links') return { path: join(dir, 'bunny-links.ts') };
        if (path === '@mavis/shared/bunny-task-report') return { path: join(dir, 'bunny-task-report.ts') };
        if (path === '@mavis/shared/agent-coordination') return { path: join(dir, 'agent-coordination.ts') };
        if (path === '@mavis/conversation-contract') return { path: join(dir, 'conversation-contract/index.ts') };
        if (importer === join(dir, 'application/session/root-application.ts')) {
          if (path === '../errors.js') return { path: 'application/errors', namespace: 'fixture' };
          if (path === '../../service/session-system/index.js') {
            return { path: join(dir, 'service/session-system/sessions/root/root-invariant-service.ts') };
          }
          if (path === '../../service/agent/index.js') return { path: join(dir, 'service/agent/errors.ts') };
        }
        if (fixtures.has(path)) return { path, namespace: 'fixture' };
        if (path === 'node:module' && importer === join(dir, 'client.ts')) {
          return { path: join(host, 'runtime-sqlite-module.mjs') };
        }
      });
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: fixtures.get(path), resolveDir: dir }));
    } }],
  });
}

async function execute(dir) {
  const api = await import(pathToFileURL(join(dir, 'store.mjs')));
  const { installMobileFilesystem } = await import(pathToFileURL(join(dir, 'fs.mjs')));
  const context = { buildEnv: 'prod', internalBuild: false, insideBuild: false };
  const enabled = (explicit, remote) => api.isBunnyEnabledInConfig(
    api.withEffectiveBunny({ bunny: { enabled: explicit } }, remote, context));
  assert.equal(enabled(true, api.getBunnyMissingPolicy(context)), false);
  assert.equal(enabled(undefined, { defaultEnabled: true }), false);
  assert.equal(enabled(true, {}), true);
  assert.equal(enabled(false, { defaultEnabled: true }), false);
  assert.equal(enabled(true, { forceDisabled: true }), false);
  const module = { exports: {} }, addon = { exports: {} };
  process.dlopen(addon, library);
  new Function('require', 'module', 'exports', fs.readFileSync(wrapper, 'utf8'))(createRequire(import.meta.url), module, module.exports);
  const binding = addon.exports;
  binding.setFdVfs(3,4,5,6,7,8,9,10);
  for (let fd = 3; fd <= 10; fd++) fs.closeSync(fd);
  const metadata = binding.fdVfsMetadata, bunnyMetadata = binding.bunnyFdVfsMetadata;
  const read = fs.readFileSync.bind(fs), write = fs.writeFileSync.bind(fs);
  const filesystem = installMobileFilesystem({ files: {
    readSync(name) {
      try { return read(join(dir, name)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    replaceSync(name, bytes) { write(join(dir, name), bytes); return 'published'; },
  }, metadata, bunnyMetadata });
  const dataDir = filesystem.runtimeRoot;
  const open = (name) => (options) => new module.exports(name, { ...options, nativeBinding: binding });
  const lease = api.bindRuntimeSqlite({ dataDir, open: open('state.db'), metadata,
    bunny: { open: open('bunny.db'), metadata: bunnyMetadata } });
  const store = api.openBunnyStoreLazily({ dataDir, nowMs: () => mode === 'first' ? 100 : 200 });
  let policy = api.getBunnyMissingPolicy(context);
  // Synthetic primary sessions, using the reviewed Drizzle column names.
  // No main migrations, model call, HTTP service or real account here.
  const main = new api.DatabaseClient({ dataDir });
  if (mode === 'first') {
    probeSchema(api, main);
    for (const visibility of ['visible', 'hidden']) {
      main.db.insert(api.sessions).values({ sessionId: visibility, recordJson: '{}', updatedAtMs: 42,
        columnarVersion: 3, sessionKind: 'conversation', visibility, sessionType: 'root', agentName: 'fixture' }).run();
    }
  }
  const reviews = [], events = [];
  const review = { async assertWritable(text) { reviews.push(text); if (text === 'denied') throw Error('private'); } };
  const catalog = new api.ArtifactLibraryService(main.db, store.db, dataDir,
    { rootAgents: ['bunny'], itemReview: { name: review, goal: review } });
  const worklines = new api.BunnyWorklineService(catalog, row => events.push(row));
  // Discard the simulated Agent pointer on restart. Only the primary FD
  // database can supply the previously created Session to the invariant.
  const sessions = api.createSessionRepository({ db: main.db });
  const created = [];
  const pointer = {};
  if (mode === 'first') {
    await sessions.create({ sessionId: 'other-root', agentName: 'other', workspaceDir: dataDir,
      runtime: 'pi-agent', sessionType: 'root', sessionKind: 'conversation', visibility: 'hidden' });
    pointer.id = 'other-root';
  }
  const { roots, coordinator, messages } = probeRoot(api, main, dataDir, store, sessions, created, pointer);
  const dispatch = createDispatchFixture(api, main, sessions, coordinator, messages);
  const { queue, turns, wakes } = dispatch;
  const { ingress, query } = probeIngress(api, sessions, messages, dispatch, main.rawDb);
  const session = createBunnyStoreSession({ store, worklines, coordinator, ingress, query, enabled: () => enabled(true, policy), readWorklines: api.readBunnyWorklines });
  try {
    let calls = 0;
    store.whenOpened(() => calls++);
    await assert.rejects(session.listSpaces(), { code: 'bunny_disabled' });
    policy = {};
    assert.equal(store.hasData(), mode !== 'first');
    assert.equal(calls, 0);
    if (mode === 'corrupt') {
      await assert.rejects(session.listSpaces(), { code: 'bunny_store_unavailable' });
      await assert.rejects(session.listSpaces(), { code: 'bunny_store_unavailable' });
      assert.equal(calls, 0);
      return;
    }
    assert.equal(await roots.hasRoot('bunny'), mode !== 'first');
    const entries = await Promise.all(Array.from({ length: 4 }, () => session.enterMain()));
    const rootId = entries[0].sessionId;
    assert.match(rootId, /^mvs_[a-f0-9]{32}$/);
    for (const entry of entries) assert.deepEqual(entry, { sessionId: rootId, spaceId: null });
    assert.equal(pointer.id, rootId);
    assert.equal(created.length, mode === 'first' ? 1 : 0);
    assert.equal(await roots.hasRoot('bunny'), true);
    const root = await sessions.get(rootId);
    assert.equal(root.title, 'Main');
    assert.equal(root.visibility, 'hidden');
    assert.equal(root.origin, 'root-repair');
    assert.equal((await sessions.get('other-root')).agentName, 'other');
    pointer.id = 'other-root';
    assert.equal((await session.enterMain()).sessionId, rootId);
    assert.equal(pointer.id, rootId);
    assert.deepEqual((await sessions.list({ agentName: 'bunny', includeHidden: true })).map(s => s.sessionId), [rootId]);
    assert.equal(main.rawDb.prepare('SELECT count(*) n FROM local_runtime_sessions_fts WHERE session_id=?').get(rootId).n, 1);
    assert.equal(await coordinator.initializedAtMs(), 100);
    assert.ok(fs.statSync(join(dataDir, 'bunny/memory')).isDirectory());
    const initial = await session.listSpaces();
    assert.equal(initial.length, mode === 'first' ? 0 : 1);
    assert.equal(calls, 1);
    assert.equal(store.unavailable, undefined);
    assert.equal(store.rebuiltFrom, undefined);
    assert.equal(api.readBunnyInitializedAt(store.db), 100);
    assert.equal(api.readBunnyStoreCreatedAt(store.db), 100);
    if (mode === 'first') {
      const row = await session.createSpace({ name: '移动工作区', goal: '开发' });
      const directory = worklines.directory(row.id);
      assert.equal(row.name, '移动工作区');
      assert.equal(row.goal, '开发');
      await assert.rejects(session.createSpace({ name: row.name }), { code: 'bunny_space_conflict' });
      await assert.rejects(session.updateSpace(row.id, { name: 'denied' }), { code: 'bunny_space_outcome_unknown' });
      assert.equal((await session.listSpaces())[0].name, row.name);
      const updated = await session.updateSpace(row.id, { name: '移动端', goal: '发布测试' });
      assert.equal(updated.id, row.id);
      assert.equal(worklines.directory(row.id), directory);
      assert.deepEqual(reviews, ['移动工作区', '开发', 'denied', '移动端', '发布测试']);
      assert.deepEqual(events, [row, updated]);
      await session.linkSession(row.id, 'visible');
      for (const id of ['hidden', 'missing']) {
        await assert.rejects(session.linkSession(row.id, id), { code: 'bunny_space_outcome_unknown' });
      }
    }
    const rows = await session.listSpaces();
    assert.equal(rows.length, 1);
    const [space] = rows;
    assert.equal(space.name, '移动端');
    assert.equal(space.goal, '发布测试');
    assert.deepEqual(await session.enterMain(space.id), { sessionId: rootId, spaceId: space.id });
    assert.equal(coordinator.viewState().spaceId, space.id);
    await assert.rejects(session.enterMain('unknown'), { code: 'bunny_space_missing' });
    assert.equal(coordinator.viewState().spaceId, space.id);
    if (mode === 'reopen') {
      assert.equal(await session.queuedStatus('redeliver'), 'claimed');
      await dispatch.recover(rootId);
    }
    if (mode === 'reopen') {
      const prior = await session.history();
      assert.equal(prior.messages[0].text, '稍后执行');
      assert.equal(prior.messages.at(-2).text, '恢复派发');
      assert.equal(prior.messages.at(-1).text, '回复：恢复派发');
    }
    const pending = await ingress.listQueued(rootId);
    assert.equal(pending.length, mode === 'first' ? 0 : 1);
    if (mode === 'reopen') {
      const previous = await ingress.findQueuedByClientRequestId(rootId, 'persist');
      assert.equal(previous.itemId, pending[0].itemId);
      assert.equal(previous.message.content, '重启保留');
      assert.equal(previous.status, 'queued');
      assert.equal(wakes.length, 0);
      assert.equal(await session.queuedStatus('persist'), 'queued');
      assert.equal(await session.cancelQueued('persist'), 'cancelled');
      assert.equal(await session.queuedStatus('persist'), 'absent');
    }
    const receipt = await session.submitText(space.id, '测试', 'fixture-request');
    assert.equal(receipt.mode, 'queued');
    assert.equal(wakes.length, 1);
    assert.equal(wakes[0].view.spaceId, space.id);
    assert.equal(wakes[0].id, rootId);
    const item = await ingress.findQueuedByClientRequestId(rootId, 'fixture-request');
    assert.equal(item.message.content, '测试');
    assert.equal(item.source, 'api');
    assert.equal(item.sessionId, rootId);
    assert.equal(item.agentName, 'bunny');
    assert.equal(item.status, 'queued');
    assert.equal((await ingress.listQueued(rootId)).length, 1);
    assert.equal(await session.queuedStatus('fixture-request'), 'queued');
    const duplicate = await session.submitText(space.id, '测试', 'fixture-request');
    assert.equal(duplicate.turnId, receipt.turnId);
    assert.equal((await ingress.listQueued(rootId)).length, 1);
    assert.equal(await session.cancelQueued('fixture-request'), 'cancelled');
    assert.equal(coordinator.viewState().spaceId, space.id);
    assert.equal(await session.cancelQueued('fixture-request'), 'absent');
    assert.deepEqual(await duplicate.completion, { status: 'aborted', turnId: receipt.turnId });
    assert.deepEqual(await receipt.completion, { status: 'aborted', turnId: receipt.turnId });
    assert.deepEqual(await ingress.listQueued(rootId), []);
    await dispatch.exercise(session, rootId, space.id, mode === 'first');
    const latest = await session.history({ limit: 1 });
    assert.equal(latest.sessionId, rootId);
    assert.equal(latest.hasMore, true);
    assert.equal(latest.messages[0].role, mode === 'first' ? 'user' : 'assistant');
    assert.equal(latest.messages[0].text, mode === 'first' ? '中断' : '回复：下一轮');
    const older = await session.history({ limit: 1, before: latest.nextCursor });
    assert.notEqual(older.messages[0].id, latest.messages[0].id);
    assert.deepEqual(await messages.listTurn(rootId, receipt.turnId), []);
    assert.deepEqual((await messages.list('other-root')).messages, []);
    if (mode === 'first') {
      await session.submitText(null, '恢复派发', 'redeliver');
      const next = await session.submitText(null, '重启保留', 'persist');
      assert.equal(next.mode, 'queued');
      assert.notEqual(next.turnId, receipt.turnId);
      assert.equal(wakes.at(-1).view.spaceId, undefined);
      await dispatch.prepareRestart(rootId);
    }
    await session.enterMain(null);
    assert.equal(coordinator.viewState().spaceId, undefined);
    assert.equal(session.sessionSpace(rootId), undefined);
    assert.equal(session.sessionSpace('visible'), space.id);
    assert.equal(session.sessionSpace('hidden'), undefined);
    assert.equal(session.sessionSpace('missing'), undefined);
    const directory = worklines.directory(space.id);
    const meta = JSON.parse(fs.readFileSync(join(directory, 'meta.json'), 'utf8'));
    assert.equal(meta.space_id, space.id);
    assert.equal(meta.space_name, space.name);
    assert.equal(meta.goal, space.goal);
    assert.ok(fs.readFileSync(join(directory, 'context.md'), 'utf8').includes(space.goal));
    assert.deepEqual(api.readPendingBunnyFirstUses(store.db), ['dispatch', 'report']);
    assert.equal(main.rawDb.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='local_runtime_task_spaces'").get().n, 0);
    process.stdout.write(rootId);
    policy = { forceDisabled: true };
    await assert.rejects(session.listSpaces(), { code: 'bunny_disabled' });
    await assert.rejects(store.backup('/tmp/denied.sqlite'), { code: 'runtime_sqlite_backup_unavailable' });
  } finally {
    await dispatch.close();
    session.close();
    assert.throws(() => store.open(), /closed/);
    main.close();
    lease.finish(true);
    filesystem.close();
  }
}

if (library === '--input-digests') {
  console.log(JSON.stringify(Object.fromEntries(Object.entries({ ...inputs, ...libraryInputs })
    .map(([name, hash]) => [inputPath(name), hash]))));
} else if (library === '--list-inputs') {
  for (const name of Object.keys({ ...inputs, ...libraryInputs })) console.log(inputPath(name));
} else if (library === '--build-store') {
  fs.mkdirSync(wrapper, { recursive: true });
  await build(wrapper);
} else if (library === '--preview') {
  const re2 = join(here, '../mobile-runtime-bundle/node_modules/re2js');
  assert.equal(JSON.parse(fs.readFileSync(join(re2, 'package.json'), 'utf8')).version, '2.11.0');
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-preview-'));
  try {
    fs.mkdirSync(join(dir, 'schema'));
    await build(dir);
    const esbuild = await import('../model-sdk-probe/node_modules/esbuild/lib/main.js');
    const runtime = await esbuild.build({ platform: 'node', target: 'node24', format: 'esm',
      bundle: true, write: false, metafile: true, absWorkingDir: here,
      // Keep the random scratch path out of esbuild's source comments.
      // Only the stdin entry may resolve the verified intermediate bundle.
      plugins: [{ name: 'bunny-preview-store', setup(b) {
        b.onResolve({ filter: /^\.\/store\.mjs$/ }, args => {
          if (args.importer === '<stdin>') return { path: 'store.mjs', namespace: 'bunny-verified' };
        });
        b.onLoad({ filter: /^store\.mjs$/, namespace: 'bunny-verified' }, () => ({
          contents: fs.readFileSync(join(dir, 'store.mjs')), loader: 'js', resolveDir: dir,
        }));
      } }],
      banner: { js: "import {createRequire as previewRequire} from 'node:module'; const require=previewRequire(import.meta.url);" },
      stdin: { resolveDir: dir, contents: `
        import * as api from './store.mjs';
        import { startPreview } from ${JSON.stringify(join(here, 'bunny-preview.mjs'))};
        export const startMobileBotRuntime = options => startPreview(api, options);
      ` },
    });
    assert.ok(Object.hasOwn(runtime.metafile.inputs, 'bunny-verified:store.mjs'));
    const hash = value => createHash('sha256').update(value).digest('hex');
    fs.mkdirSync(wrapper);
    const files = { 'runtime.mjs': runtime.outputFiles[0].contents, 'filesystem.mjs': fs.readFileSync(join(dir, 'fs.mjs')),
      'resources.json': '[]', 'THIRD-PARTY-NOTICES.txt': 'Bunny Preview | MiniMax-AI/minimax-code @ 787f87af8420e55fb7f3c51e254db696e6eb3ab2\n' +
        'RE2JS\n' + fs.readFileSync(join(re2,'LICENSE'),'utf8') +
        '\nBunny Plugins @ 83d6ef829e74471eef2ab0adfac9fad361c71967\n' +
        fs.readFileSync(join(here,'../bunny-plugins/mobile-notices.generated.txt'),'utf8') };
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(join(wrapper, name), value);
    const root = join(here, '../mobile-runtime-bundle');
    const paths = [script, join(host, 'mobile-filesystem.mjs'), ...Object.keys(runtime.metafile.inputs)
      .filter(name => name !== '<stdin>' && name !== 'bunny-verified:store.mjs' && !resolve(here, name).startsWith(dir + '/'))
      .map(name => resolve(here, name)).filter(name => name.startsWith(resolve(here, '../..')) && !name.includes('node_modules'))];
    const inputs = Object.fromEntries(paths.map(name => [relative(root, name).split(sep).join('/'), hash(fs.readFileSync(name))]));
    fs.writeFileSync(join(wrapper, 'mobile-manifest.json'), JSON.stringify({
      upstream: { commit: '787f87af8420e55fb7f3c51e254db696e6eb3ab2' }, inputs,
      dependencyLockSha256: hash(fs.readFileSync(join(root, 'package-lock.json'))),
      runtimeSha256: hash(files['runtime.mjs']), filesystemSha256: hash(files['filesystem.mjs']),
      resourcesSha256: hash(files['resources.json']), noticesSha256: hash(files['THIRD-PARTY-NOTICES.txt']),
    }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} else if (library === '--bundle-chat') {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-bundle-'));
  try {
    fs.mkdirSync(join(dir, 'schema'));
    await build(dir);
    const esbuild = await import('../model-sdk-probe/node_modules/esbuild/lib/main.js');
    const result = await esbuild.build({ platform: 'node', target: 'node24', format: 'cjs',
      bundle: true, write: false, define: { 'import.meta.url': JSON.stringify('file:///mbot-code/bunny-probe.mjs') },
      stdin: { resolveDir: dir, contents: `
        import * as api from './store.mjs';
        import { installMobileFilesystem } from './fs.mjs';
        import { runBunnyChat } from ${JSON.stringify(join(here, 'bunny-chat-probe.mjs'))};
        export const run = opts => runBunnyChat({...opts, api, installMobileFilesystem});
      ` },
    });
    fs.writeFileSync(wrapper, result.outputFiles[0].contents, { flag: 'wx' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} else if (mode) {
  await execute(source);
} else {
  const dir = fs.mkdtempSync(join(tmpdir(), 'bunny-open-'));
  const fds = [];
  try {
    fs.mkdirSync(join(dir, 'schema'));
    await build(dir);
    for (let i = 0; i < 8; i++) fds.push(fs.openSync(join(dir, String(i)), 'wx+', 0o600));
    let originalRoot;
    for (const step of ['first', 'reopen', 'corrupt']) {
      const bad = Buffer.from('not a database');
      const before = step === 'corrupt' && fs.readFileSync(join(dir, '0'));
      if (step === 'corrupt') {
        fs.ftruncateSync(fds[4], 0);
        fs.writeSync(fds[4], bad, 0, bad.length, 0);
      }
      const result = execFileSync(process.execPath, [script, library, wrapper, dir, step], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit', ...fds], timeout: 15000, env: {},
      });
      if (step === 'first') {
        assert.match(result, /^mvs_[a-f0-9]{32}$/);
        originalRoot = result;
      } else assert.equal(result, step === 'reopen' ? originalRoot : '');
      assert.ok(fs.fstatSync(fds[0]).size > 0);
      if (step === 'corrupt') {
        assert.deepEqual(fs.readFileSync(join(dir, '4')), bad);
        assert.deepEqual(fs.readFileSync(join(dir, '0')), before);
      }
    }
    console.log('PASS: official Bunny store lazy open, official root creation and pointer repair, official queue dispatch, durable Turn admission, rejection, settlement and restart recovery with fixture executor, Space create/update/link, durable mirrors, restart, corruption refusal; Linux host only');
  } finally {
    for (const fd of fds) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
