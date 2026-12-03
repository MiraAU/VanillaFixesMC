import { world, system, ItemStack } from "@minecraft/server";

const TARGET_LEAVES = new Set([
    "minecraft:oak_leaves",
    "minecraft:dark_oak_leaves",
]);

const TARGET_LOGS = new Set([
    "minecraft:oak_log",
    "minecraft:dark_oak_log",
    "minecraft:oak_wood",
    "minecraft:dark_oak_wood",
]);

// config
const APPLE_DROP_CHANCE = 0.3;
const LOG_SCAN_RADIUS = 6;
const DECAY_CHECK_INTERVAL_TICKS = 5;
const MAX_TRACK_TICKS = 20 * 60 * 10;
const MAX_TRACKED_LEAVES = 4000;

const trackedLeaves = new Map();

function getBlockKey(dimensionId, location) {
    return `${dimensionId}:${location.x},${location.y},${location.z}`;
}

function tryDropApples(dimension, location) {
    if (Math.random() >= APPLE_DROP_CHANCE) return;

    const amount = Math.random() < 0.5 ? 1 : 2;
    const dropPos = {
        x: location.x + 0.5,
        y: location.y + 0.5,
        z: location.z + 0.5,
    };

    dimension.spawnItem(new ItemStack("minecraft:apple", amount), dropPos);
}

function queueLeafScanAroundLog(dimension, center) {
    const minY = dimension.heightRange.min;
    const maxY = dimension.heightRange.max - 1;
    const expiresAtTick = system.currentTick + MAX_TRACK_TICKS;

    function* scanJob() {
        let ops = 0;

        for (let dx = -LOG_SCAN_RADIUS; dx <= LOG_SCAN_RADIUS; dx++) {
            const remX = LOG_SCAN_RADIUS - Math.abs(dx);

            for (let dy = -remX; dy <= remX; dy++) {
                const y = center.y + dy;
                if (y < minY || y > maxY) continue;

                const remXY = remX - Math.abs(dy);

                for (let dz = -remXY; dz <= remXY; dz++) {
                    const loc = { x: center.x + dx, y, z: center.z + dz };
                    const key = getBlockKey(dimension.id, loc);

                    const existing = trackedLeaves.get(key);
                    if (existing) {
                        existing.expiresAtTick = expiresAtTick;
                    } else if (trackedLeaves.size < MAX_TRACKED_LEAVES) {
                        let block;
                        try {
                            block = dimension.getBlock(loc);
                        } catch {
                            block = undefined;
                        }

                        if (block && TARGET_LEAVES.has(block.typeId)) {
                            const isPersistent = block.permutation.getState("persistent_bit");
                            if (isPersistent === false) {
                                trackedLeaves.set(key, {
                                    dimension,
                                    location: loc,
                                    expiresAtTick,
                                });
                            }
                        }
                    }

                    ops++;
                    if (ops >= 50) {
                        ops = 0;
                        yield;
                    }
                }
            }
        }
    }

    system.runJob(scanJob());
}

world.afterEvents.playerBreakBlock.subscribe((event) => {
    const { block, brokenBlockPermutation, itemStackBeforeBreak } = event;
    const brokenId = brokenBlockPermutation.type.id;
    const key = getBlockKey(block.dimension.id, block.location);

    trackedLeaves.delete(key);

    if (TARGET_LEAVES.has(brokenId)) {
        if (itemStackBeforeBreak?.typeId === "minecraft:shears") {
            return;
        }
        tryDropApples(block.dimension, block.location);
        return;
    }

    if (TARGET_LOGS.has(brokenId)) {
        queueLeafScanAroundLog(block.dimension, block.location);
    }
});

world.afterEvents.blockExplode.subscribe((event) => {
    const { block, explodedBlockPermutation } = event;
    const explodedId = explodedBlockPermutation.type.id;
    const key = getBlockKey(block.dimension.id, block.location);

    trackedLeaves.delete(key);

    if (TARGET_LEAVES.has(explodedId)) {
        tryDropApples(block.dimension, block.location);
        return;
    }

    if (TARGET_LOGS.has(explodedId)) {
        queueLeafScanAroundLog(block.dimension, block.location);
    }
});

system.runInterval(() => {
    if (trackedLeaves.size === 0) return;

    const now = system.currentTick;

    for (const [key, entry] of trackedLeaves) {
        if (now > entry.expiresAtTick) {
            trackedLeaves.delete(key);
            continue;
        }

        let block;
        try {
            block = entry.dimension.getBlock(entry.location);
        } catch {
            continue;
        }

        if (!block) {
            continue;
        }

        if (TARGET_LEAVES.has(block.typeId)) {
            if (block.permutation.getState("persistent_bit") === true) {
                trackedLeaves.delete(key);
            }
            continue;
        }

        trackedLeaves.delete(key);
        if (block.isAir) {
            tryDropApples(entry.dimension, entry.location);
        }
    }
}, DECAY_CHECK_INTERVAL_TICKS);