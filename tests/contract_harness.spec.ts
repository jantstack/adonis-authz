/**
 * La regla de capacidades del juez, ejecutable: una capacidad declarada
 * `true` sin par registrado, o `exhaustiveLists: false` sin tope conocido, se
 * rechazan al registrar el contrato — un `skip` con otro nombre no pasa.
 * Y `level` hace lo que dice: sin él solo se registran los casos core.
 *
 * Japa no deja registrar grupos desde un test en marcha, así que el juez se
 * registra contra una API falsa que solo anota títulos.
 */

import { test } from '@japa/runner'
import { registerAuthorizationDriverContract, uncoveredCapabilities } from '../src/testing/contract.js'
import type { ContractTestApi } from '../src/testing/contract.js'
import type { ContractLevel, DriverCapabilities } from '../src/testing/main.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'

const NONE: DriverCapabilities = {
  hierarchyFacts: false,
  transactionalWrites: false,
  truncationSignal: false,
  singleCheckAuthorize: false,
  injectableClock: false,
  exhaustiveLists: true,
  listDenies: false,
  purgeRole: false,
  countRoleAssignments: false,
  serializedCatalogWrites: false,
  roleInheritanceNative: false,
  listObjectsInherited: false,
  canonicalScopeReads: false,
  enumerateFacts: false,
}

function fakeApi(): { api: ContractTestApi; titles: string[] } {
  const titles: string[] = []
  return {
    titles,
    api: {
      group: (_title, define) => define({ each: { setup: () => {} }, teardown: () => {} }),
      test: (title) => {
        titles.push(title)
        return { timeout: () => {} }
      },
    },
  }
}

function register(
  capabilities: DriverCapabilities,
  options: { level?: ContractLevel; limits?: { listMaxResults?: number } } = {}
): string[] {
  const { api, titles } = fakeApi()
  registerAuthorizationDriverContract(
    {
      name: 'harness-de-prueba',
      level: options.level,
      capabilities,
      limits: options.limits,
      makeDriver: () => new DatabaseAuthorizationDriver(),
      seedCatalog: async () => {},
      cleanup: async () => {},
    },
    api
  )
  return titles
}

test.group('juez — regla de capacidades y niveles', () => {
  test('declarar true una capacidad sin par registrado se rechaza al registrar', ({ assert }) => {
    // El par `whenTrue` de truncationSignal llega en Fase 1 (L0.7).
    assert.throws(
      () => register({ ...NONE, truncationSignal: true }, { level: '2.0' }),
      /'truncationSignal: true'/
    )
  })

  test('exhaustiveLists:false sin limits.listMaxResults se rechaza al registrar', ({ assert }) => {
    assert.throws(() => register({ ...NONE, exhaustiveLists: false }, { level: '2.0' }), /listMaxResults/)
  })

  test('exhaustiveLists:false con tope registra el caso de frontera con ese número', ({ assert }) => {
    const titles = register({ ...NONE, exhaustiveLists: false }, { level: '2.0', limits: { listMaxResults: 3 } })
    assert.include(titles, 'frontera del tope: 3 asignaciones directas se devuelven enteras')
  })

  // 3b-2e · E2: los pares `roleInheritanceNative` y `listObjectsInherited`
  // registran su cara `false` en TODOS los niveles (son del puerto 1.x), así
  // que cada cuenta literal de abajo sube en 2 respecto a 3b-2d.
  //
  // 3b-2k · K1: dos pares MÁS. `canonicalScopeReads` registra una cara en
  // todos los niveles (+1 en las cuatro cuentas) y `hierarchyFacts` estrena
  // una segunda cara por lado, en `'2.1'` (`authorizeMany` con el árbol
  // caído): +1 más de 2.1 en adelante.
  //
  // Estrategia 2.5.0 · firma 4 (regla D15): el par `experimental` registra UNA cara en TODOS los niveles (es la
  // declaración del driver y la copia del manager, sin nivel): +1 en TODAS las cuentas literales de este fichero
  // (41→42, 54→55, 72→73, 66→67, 85→86, 80→81, 89→90, 90→91, 76→77).
  //
  // Rotación 2 · cierre 3 (regla D15, L12): el par `snapshotDecisions` registra su cara `false` (la de `NONE`, que no
  // trae la clave) desde `'2.1'` —necesita `listDenies`—: +1 en las cuentas de 2.1 y 2.2, ninguna en core/2.0
  // (73→74, 67→68, 86→87, 81→82, 90→91, 91→92, 77→78).
  //
  // E3b · 2.5.3 (firma A-2 del dueño, 2026-12-08): el par `writeAuthorityPool` (D15) registra UNA cara en TODOS los
  // niveles (como `experimental`; omitida en `NONE` ⇒ un caso que juzga la cara del driver): +1 en las diez cuentas
  // literales de este fichero (42→43, 55→56, 74→75, 68→69, 87→88, 82→83, 91→92, 42→43, 92→93, 78→79).
  test('sin level se registran solo los casos core; con 2.0 y 2.1 se añaden los nuevos, anidados', ({ assert }) => {
    const core = register(NONE)
    const full = register(NONE, { level: '2.0' })
    const primitives = register({ ...NONE, listDenies: true }, { level: '2.1' })
    assert.lengthOf(core, 43)
    assert.lengthOf(full, 56)
    assert.lengthOf(primitives, 75)
    // Todo caso core está también en 2.0, y todo 2.0 en 2.1: un harness de
    // un nivel anterior no pierde nada, y uno de 2.1 no puede saltarse nada.
    for (const title of core) assert.include(full, title)
    for (const title of full) assert.include(primitives, title)
    // El par de capacidad se juzga en TODOS los niveles (H1): declarar
    // `exhaustiveLists: true` en un harness core no es un skip.
    assert.include(core, 'listas exhaustivas: 1.200 asignaciones directas se devuelven enteras')
  })

  test("listDenies es un par de capacidad de '2.1' (I5): true ⇒ los casos que restan denies; false ⇒ el caso «lo dice con 500 UNSUPPORTED»; true en core/2.0 se rechaza (no hay caso que lo observe)", ({
    assert,
  }) => {
    // Juez D15 · clave omitida (ensayo rc.1): `snapshotDecisions` se declara `false` EXPLÍCITO aquí para fijar su cara
    // `false` (omitida, la cara la elegiría el driver en un único caso; ver el grupo de abajo). La cuenta no cambia.
    const withIt = register({ ...NONE, listDenies: true, snapshotDecisions: false }, { level: '2.1' })
    const without = register({ ...NONE, listDenies: false, snapshotDecisions: false }, { level: '2.1' })
    // Rotación 2 · cierre 3b (tester 🟡 6): la cara `false` de `snapshotDecisions` que COMPONE restando denies también
    // necesita `listDenies`; sin él se registra la cara de solo-declaración (su título lo dice).
    const needIt = withIt.filter((t) => /^(listDenies|effectivePermissions|authorizedScopes|el catálogo que decide|snapshotDecisions:false · authorization)/.test(t))
    assert.lengthOf(needIt, 8)
    for (const title of needIt) assert.notInclude(without, title)
    const says = 'sin listDenies en el puerto: listDenies, effectivePermissions y authorizedScopes son 500 E_AUTHZ_UNSUPPORTED nombrándolo (nunca un [] simulado); el puerto 2.0 sigue respondiendo'
    assert.include(without, says)
    assert.notInclude(withIt, says)
    const declarationOnly = without.filter((t) => /^snapshotDecisions:false · \(sin listDenies: solo la declaración\)/.test(t))
    assert.lengthOf(declarationOnly, 1)
    assert.isEmpty(withIt.filter((t) => /^snapshotDecisions:false · \(sin listDenies/.test(t)))
    // Todo lo demás de 2.1 se juzga igual con y sin la capacidad.
    for (const title of withIt) if (!needIt.includes(title)) assert.include(without, title)
    assert.lengthOf(without, withIt.length - needIt.length + 2)
    // Y el literal, para que el número documentado no pueda deslizarse en silencio.
    assert.lengthOf(without, 69)
    // Sin nivel 2.1 no hay caso que observe `listDenies: true`: se rechaza, como cualquier promesa sin juez.
    assert.throws(() => register({ ...NONE, listDenies: true }), /'listDenies: true'/)
    assert.throws(() => register({ ...NONE, listDenies: true }, { level: '2.0' }), /'listDenies: true'/)
  })

  test("3B: '2.2' añade los casos de roles locales anidados sobre '2.1'; purgeRole es un par de capacidad solo en '2.2' (true ⇒ la purga; false ⇒ «lo dice con 500»; true por debajo se rechaza); listDenies tiene cara 2.2 (defineScopedRole ⇒ 500 sin él)", ({
    assert,
  }) => {
    const base = { ...NONE, listDenies: true }
    const primitives = register(base, { level: '2.1' })
    const scoped = register(base, { level: '2.2' })
    const withPurge = register({ ...base, purgeRole: true }, { level: '2.2' })
    const withoutDenies = register(NONE, { level: '2.2' })
    for (const title of primitives) assert.include(scoped, title)
    // 7 casos de driver (B2, uno de ellos «por nivel, no por conjunto», otro
    // la ambigüedad de 3D · M1 y otro la paridad de nivel de 3D · N1) +
    // assignableAt (B5) + par purgeRole (B4).
    //
    // Desde 3E · P4 la API de DELEGACIÓN entera —`defineScopedRole` (B3/B7),
    // `effectivePermissions` por uuid y la carrera de dos define (3D ·
    // M1/M2)— cuelga del par `purgeRole`: un driver que no sabe purgar no
    // puede tener roles locales (el 500 llega ANTES de escribir), así que su
    // policy no se le juzga. El par es asimétrico: la cara `true` suma esos
    // 3 casos MÁS el de `purgeRole(uuid)` y el de `scopes.detached`, que
    // demuestra que NO purga roles y que la salida es `pruneOrphanRoles`
    // (3b-0 · Z1; el barrido no tiene caso propio del juez: se observa
    // dentro de ese); la `false`, uno solo (el 500 antes de escribir y su
    // salida, `pruneOrphanRoles` incluido — 3b-0b · AC3).
    //
    // Y desde 3b-2j hay un par MÁS, `countRoleAssignments`, también solo en
    // '2.2': con `false` (el de `NONE`) su cara es la que estrena el lote —el
    // barrido dice `undefined` y nunca `false`—, así que suma uno a los tres
    // recuentos de abajo.
    //
    // Y desde 3b-3b hay OTRO par, `enumerateFacts` (ser el ORIGEN de
    // `authz:reconcile`), también solo en '2.2': con `false` (el de `NONE`)
    // su cara es «el driver no puede ser origen y la pasada lo DICE», así que
    // vuelve a sumar uno.
    //
    // Y desde el lote «antes de RC» · F4 hay un caso MÁS de roles locales en '2.2' (F-1: un deny en el OWNER sigue ganando
    // mientras el scope sale del owner y vuelve, paridad entre drivers), así que suma uno.
    //
    // Y desde asentar · cierre 2 (D-1) OTRO más en '2.2': `revoke` por slug decide con el catálogo en fresco aunque el
    // memo tenga ventana (K4, paridad entre drivers), así que suma uno.
    assert.lengthOf(scoped, primitives.length + 13)
    assert.lengthOf(scoped, 88)
    assert.lengthOf(scoped.filter((t) => /^sin enumerateFacts el driver NO puede ser el origen/.test(t)), 1)
    assert.lengthOf(
      register({ ...base, enumerateFacts: true }, { level: '2.2' }).filter((t) => /^enumerateFacts: los hechos/.test(t)),
      1,
      'la otra cara del par: entregar los hechos paginados'
    )
    assert.lengthOf(scoped.filter((t) => /^sin countRoleAssignments: el puerto NO lo trae/.test(t)), 1)
    assert.lengthOf(
      register({ ...base, countRoleAssignments: true }, { level: '2.2' }).filter((t) => /^countRoleAssignments\(uuids\) cuenta/.test(t)),
      1,
      'la otra cara del par: el conteo se juzga en el puerto'
    )
    assert.isEmpty(
      register({ ...base, countRoleAssignments: true }, { level: '2.2' }).filter((t) => /^sin countRoleAssignments/.test(t))
    )
    // Sin nivel 2.2 tampoco hay caso que observe `countRoleAssignments: true`.
    assert.throws(() => register({ ...base, countRoleAssignments: true }, { level: '2.1' }), /'countRoleAssignments: true'/)
    assert.lengthOf(scoped.filter((t) => /^sin purgeRole: el puerto NO lo trae/.test(t)), 1)
    assert.isEmpty(withPurge.filter((t) => /^sin purgeRole: el puerto NO lo trae/.test(t)))
    assert.lengthOf(withPurge.filter((t) => /^purgeRole\(uuid\) revoca/.test(t)), 1)
    assert.lengthOf(withPurge.filter((t) => /^scopes\.detached purga los HECHOS/.test(t)), 1)
    // 3G · W4 · 3b-0 · Z1: de los CUATRO casos de COMPOSICIÓN que 3G añadió
    // (los que habrían cazado las tres regresiones seguidas de 3E/3F/3G),
    // TRES eran del `scopes.detached` que purgaba roles —ancestro
    // desconocido con descendientes vivos, cota superada con rango
    // insuficiente, `descendantsOf` que falla—. Z1 borró esa purga: la
    // operación no toca el catálogo, no mide rango y no enumera el subárbol,
    // así que no hay piezas que componer y los tres casos se fueron con
    // ella. Queda el de `defineScopedRole` (ensombrecer con el subárbol sin
    // enumerar), bajo el par `listDenies` como el resto de la delegación.
    assert.lengthOf(withPurge, scoped.length + 5)
    assert.lengthOf(withPurge.filter((t) => /^composición \(3G · W4/.test(t)), 1)
    // Sin listDenies en 2.2: la cara «defineScopedRole lo dice con 500» sustituye a la de la delegación.
    assert.lengthOf(withoutDenies, 83)
    assert.lengthOf(withoutDenies.filter((t) => /^sin listDenies en el puerto: defineScopedRole/.test(t)), 1)
    assert.isEmpty(withoutDenies.filter((t) => /^defineScopedRole:/.test(t)))
    assert.isEmpty(scoped.filter((t) => /^defineScopedRole:/.test(t)))
    assert.lengthOf(withPurge.filter((t) => /^defineScopedRole:/.test(t)), 1)
    // Sin nivel 2.2 no hay caso que observe `purgeRole: true`.
    assert.throws(() => register({ ...base, purgeRole: true }, { level: '2.1' }), /'purgeRole: true'/)
    assert.throws(() => register({ ...NONE, purgeRole: true }), /'purgeRole: true'/)
    // Y con el reloj, los 4 de J1 se suman igual.
    assert.lengthOf(register({ ...base, injectableClock: true }, { level: '2.2' }), 92)
  })

  test("3E · R2: serializedCatalogWrites es un par de capacidad de '2.2': true ⇒ la carrera de dos define exige EXACTAMENTE un ganador y 422 para el perdedor; false ⇒ la forma laxa (nunca dos, el perdedor no escribe); true sin caso que lo observe se rechaza", ({
    assert,
  }) => {
    const base = { ...NONE, listDenies: true, purgeRole: true }
    const estricto = register({ ...base, serializedCatalogWrites: true }, { level: '2.2' })
    const laxo = register(base, { level: '2.2' })
    const strictTitle = (t: string) => /^dos defineScopedRole del MISMO \(slug, nivel\).*EXACTAMENTE uno gana y el perdedor es 422/.test(t)
    const laxTitle = (t: string) => /^dos defineScopedRole del MISMO \(slug, nivel\).*nunca dos ganadores/.test(t)
    assert.lengthOf(estricto.filter(strictTitle), 1)
    assert.isEmpty(estricto.filter(laxTitle))
    assert.lengthOf(laxo.filter(laxTitle), 1)
    assert.isEmpty(laxo.filter(strictTitle))
    // Es un par exacto: la misma cuenta de casos con una cara o con la otra.
    assert.lengthOf(estricto, laxo.length)
    // Sin nivel 2.2, o sin la API de delegación (listDenies/purgeRole), no hay
    // caso que lo observe: declararlo `true` se rechaza, como cualquier
    // promesa sin juez.
    assert.throws(() => register({ ...base, serializedCatalogWrites: true }, { level: '2.1' }), /'serializedCatalogWrites: true'/)
    assert.throws(() => register({ ...NONE, serializedCatalogWrites: true }, { level: '2.2' }), /'serializedCatalogWrites: true'/)
  })

  // Estrategia 2.5.0 · firma 4: el par `experimental` (D15) — una cara por valor, en TODOS los niveles. Desde el juez D15
  // de la clave omitida (ensayo rc.1 de COGNITIV): ausente ⇒ UN caso que juzga la cara que el DRIVER declara.
  test('estrategia 2.5.0 · firma 4 · experimental: true y false registran caras DISTINTAS (un caso cada una) en core y en 2.2; ausente ⇒ UN caso que juzga la cara que declara el driver (ninguna cara fija); la cuenta no se mueve', ({ assert }) => {
    const trueFace = (t: string) => t.startsWith('experimental:true ·')
    const falseFace = (t: string) => t.startsWith('experimental:false ·')
    const fromDriver = (t: string) => t.startsWith('experimental:(omitida en el harness ⇒ la declaración del driver)')
    assert.notProperty(NONE, 'experimental', 'NONE no declara la clave (D15): ausente ⇒ la declaración del driver')
    for (const options of [{}, { level: '2.2' as const }]) {
      const caps = 'level' in options ? { ...NONE, listDenies: true, purgeRole: true } : NONE
      const absent = register(caps, options)
      const yes = register({ ...caps, experimental: true }, options)
      const no = register({ ...caps, experimental: false }, options)
      assert.deepEqual([absent.filter(trueFace).length, absent.filter(falseFace).length, absent.filter(fromDriver).length], [0, 0, 1])
      assert.isEmpty([...yes, ...no].filter(fromDriver), 'declarada explícita: manda el harness')
      assert.deepEqual([yes.filter(trueFace).length, yes.filter(falseFace).length], [1, 0])
      assert.deepEqual([no.filter(trueFace).length, no.filter(falseFace).length], [0, 1])
      assert.lengthOf(yes, absent.length)
      assert.lengthOf(no, absent.length)
    }
  })

  // L-2 (panel `{trx}`, (C)): el par `transactionalWrites` registra su cara
  // `false` en TODOS los niveles (+1 en las ocho cuentas literales de arriba:
  // 40→41, 53→54, 71→72, 65→66, 82→83, 77→78, 86→87, 75→76) — es composición
  // del manager sobre `driver.capabilities`, así que un harness `core` la
  // observa igual. Y es el ÚNICO par con las DOS caras obligatorias. L-3: la
  // cara `true` existe (rollback ⇒ CERO filas por censo + transacción ajena ⇒
  // 500 sin una sentencia) y es UN caso, como la `false`: las cuentas no se
  // mueven al declarar `true`.
  test("L-2/L-3 · transactionalWrites es un par con las DOS caras obligatorias, en todos los niveles: false ⇒ el caso «500 UNSUPPORTED con cero llamadas + 500 CONFIG al resolver»; true ⇒ el caso «rollback ⇒ CERO filas (censo) + transacción ajena ⇒ 500 sin una sentencia», en core y en '2.2', con la MISMA cuenta", ({
    assert,
  }) => {
    const face = (t: string) => /^transactionalWrites: false · \{ transaction \} en grant\/revoke\/deny\/removeDeny es 500 E_AUTHZ_UNSUPPORTED nombrando driver y operación, con CERO llamadas al driver/.test(t)
    assert.lengthOf(register(NONE).filter(face), 1, 'la cara false se registra en core')
    assert.lengthOf(register({ ...NONE, listDenies: true, purgeRole: true }, { level: '2.2' }).filter(face), 1, 'y en 2.2')
    // L-3: la cara `true`, en core y en 2.2, sin mover la cuenta.
    const trueFace = (t: string) => /^transactionalWrites: true · grant\/revoke\/deny\/removeDeny con \{ transaction \} \+ rollback ⇒ authorize sin cambio Y CERO filas \(censo\)/.test(t)
    const coreTrue = register({ ...NONE, transactionalWrites: true })
    assert.lengthOf(coreTrue.filter(trueFace), 1, 'la cara true se registra en core')
    assert.lengthOf(coreTrue.filter(face), 0, 'y la false no')
    assert.lengthOf(coreTrue, 43)
    const fullTrue = register({ ...NONE, listDenies: true, purgeRole: true, transactionalWrites: true }, { level: '2.2' })
    assert.lengthOf(fullTrue.filter(trueFace), 1, 'y en 2.2')
    assert.lengthOf(fullTrue, 93, 'la misma cuenta que con purgeRole: true y la cara false (88 + 5)')
    // Y la regla del guard, juzgada en puro: con la cara `false` SIN registrar,
    // `transactionalWrites: false` queda sin cubrir (los demás pares de nivel
    // no: `listDenies: false` en core es legítimo), y con `true` también.
    const everythingElse = new Set((Object.keys(NONE) as (keyof DriverCapabilities)[]).filter((c) => c !== 'transactionalWrites'))
    assert.deepEqual(uncoveredCapabilities(NONE, everythingElse), ['transactionalWrites'])
    assert.deepEqual(uncoveredCapabilities({ ...NONE, transactionalWrites: true }, everythingElse), ['transactionalWrites'])
    assert.deepEqual(uncoveredCapabilities(NONE, new Set([...everythingElse, 'transactionalWrites'])), [])
    assert.deepEqual(
      uncoveredCapabilities({ ...NONE, exhaustiveLists: false }, new Set()),
      ['transactionalWrites'],
      'ningún otro par exige su cara false (todo NONE en false y nada cubierto ⇒ solo este)'
    )
  })

  test('injectableClock es un par en todos los niveles (2.5 · J1): false ⇒ los tres estados en tiempo real; true ⇒ los tres estados con reloj y, en 2.1, la caducidad exacta y el clock del manager', ({
    assert,
  }) => {
    const realTime = 'expiresAt en tres estados: omitido preserva la caducidad vigente, null la quita, expirada revive (observado en tiempo real: sin reloj inyectable)'
    const clocked = 'expiresAt en tres estados con el reloj inyectado: omitido preserva la caducidad vigente, null la quita, expirada revive; el instante que vence es exacto'
    const exact = (t: string) => /^caducidad exacta con el reloj inyectado/.test(t)
    const managerClock = (t: string) => /^el manager expone el reloj \(config\.clock\)/.test(t)

    const coreWithout = register(NONE)
    const coreWith = register({ ...NONE, injectableClock: true })
    assert.include(coreWithout, realTime)
    assert.notInclude(coreWithout, clocked)
    assert.include(coreWith, clocked)
    assert.notInclude(coreWith, realTime)
    // Un caso por cara en core: el mismo tamaño, sin skip.
    assert.lengthOf(coreWith, coreWithout.length)
    assert.isEmpty(coreWith.filter(exact))

    const fullWithout = register({ ...NONE, listDenies: true }, { level: '2.1' })
    const fullWith = register({ ...NONE, listDenies: true, injectableClock: true }, { level: '2.1' })
    assert.lengthOf(fullWith.filter(exact), 1)
    assert.lengthOf(fullWith.filter(managerClock), 1)
    assert.isEmpty(fullWithout.filter(exact))
    assert.isEmpty(fullWithout.filter(managerClock))
    assert.lengthOf(fullWith, fullWithout.length + 4)
    assert.lengthOf(fullWith, 79)
  })

  test("rotación 2 · cierre 3 · snapshotDecisions es un par de '2.1' (D15): false ⇒ la cara «el puerto NO trae readSnapshot y el manager compone»; true ⇒ las DOS caras true (readSnapshot = los métodos homónimos; el manager hace UNA llamada) y no la false; ausente ⇒ UN caso que juzga la cara del driver; true por debajo de 2.1 se rechaza", ({
    assert,
  }) => {
    const falseFace = (t: string) => /^snapshotDecisions:false · /.test(t)
    const trueFace = (t: string) => /^snapshotDecisions:true · /.test(t)
    const fromDriver = (t: string) => t.startsWith('snapshotDecisions:(omitida en el harness ⇒ la declaración del driver)')
    const without = register({ ...NONE, listDenies: true, snapshotDecisions: false }, { level: '2.1' })
    const withIt = register({ ...NONE, listDenies: true, snapshotDecisions: true }, { level: '2.1' })
    const absent = register({ ...NONE, listDenies: true }, { level: '2.1' })
    assert.lengthOf(without.filter(falseFace), 1)
    assert.isEmpty(without.filter(trueFace))
    assert.lengthOf(withIt.filter(trueFace), 2)
    assert.isEmpty(withIt.filter(falseFace))
    assert.lengthOf(withIt, without.length + 1)
    // Juez D15 · clave omitida (ensayo rc.1 de COGNITIV): ausente ya NO es la cara `false` — es UN caso que, con el
    // driver del caso, juzga la cara que ESE driver declara (las dos caras capturadas, true: 2 · false: 1). Mismo total
    // que la `false` explícita; ninguna cara fija registrada; y declarada explícita, nunca ese caso.
    assert.deepEqual([absent.filter(falseFace).length, absent.filter(trueFace).length, absent.filter(fromDriver).length], [0, 0, 1])
    assert.include(absent.find(fromDriver)!, '(true: 2 caso(s) · false: 1)')
    assert.lengthOf(absent, without.length)
    assert.isEmpty([...without, ...withIt].filter(fromDriver))
    assert.isEmpty(register(NONE).filter((t) => falseFace(t) || trueFace(t) || fromDriver(t)), 'sin nivel 2.1 no hay cara: necesita listDenies')
    assert.throws(() => register({ ...NONE, snapshotDecisions: true }, { level: '2.0' }), /'snapshotDecisions: true'/)
  })
})
