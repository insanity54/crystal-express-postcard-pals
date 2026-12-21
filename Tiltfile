# Crystal Express: Postcard Pals prototype - Tilt dev workflow
# Run: tilt up  (then open http://localhost:3000)

local_resource(
    'install',
    cmd='bun install',
    deps=['package.json'],
    labels=['setup'],
)

local_resource(
    'server',
    serve_cmd='NODE_ENV=development PORT=3000 bun --hot server/index.ts',
    deps=['server', 'client', 'postage.json', 'package.json', 'tsconfig.json'],
    resource_deps=['install'],
    links=['http://localhost:3000'],
    labels=['app'],
)

# Quick sanity check (optional manual trigger)
local_resource(
    'typecheck',
    cmd='bunx tsc --noEmit -p tsconfig.json',
    deps=['server', 'tsconfig.json', 'package.json'],
    resource_deps=['install'],
    labels=['checks'],
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
)

# 4 lightweight simulated players (Socket.IO clients, no browser): visit the
# Post Office, buy stamp packs, "draw" & mail random postcards with a stamp,
# simulate minigame RP, exchange for tickets, and ride the train.
# Toggle it in the Tilt UI, or from the CLI:
#   tilt disable sim-players
#   tilt enable sim-players
local_resource(
    'sim-players',
    serve_cmd='bun bots/simulated-players.mjs',
    resource_deps=['install', 'server'],
    labels=['testing'],
)
