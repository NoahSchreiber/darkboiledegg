// Shaders of the raymarched planet, a lighter version of the desktop shaders in GodRayEngine:
// one pass instead of two, smaller textures, fewer steps, and no rays between single trees.

const FULLSCREEN = `#version 300 es
out vec2 ndc;
void main() {
    ndc = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    gl_Position = vec4(ndc, 0.0, 1.0);
}`;

const TERRAIN = `precision highp float;
precision highp int;
// Height above the planet radius: ocean floor -> beach -> plains with hills -> mountain ranges
uniform int face, width;
out vec4 result4;

const float shoreLevel = 7.56, landAmount = 0.04, seaDepth = 5.0, plainsHeight = 1.6;
const float hillHeight = 2.2, peakHeight = 17.0, mountainAmount = 0.08, seed = 1.0;

vec3 cubemapDirection(int face, vec2 uv) {
    uv = uv * 2.0 - 1.0;
    if (face == 0) return normalize(vec3( 1.0,  -uv.y, -uv.x));
    if (face == 1) return normalize(vec3(-1.0,  -uv.y,  uv.x));
    if (face == 2) return normalize(vec3( uv.x,  1.0,   uv.y));
    if (face == 3) return normalize(vec3( uv.x, -1.0,  -uv.y));
    if (face == 4) return normalize(vec3( uv.x, -uv.y,  1.0));
    return               normalize(vec3(-uv.x, -uv.y, -1.0));
}

// Random direction for a corner of the noise grid. Whole numbers, so it is the same on every GPU
vec3 gradient(ivec3 corner) {
    uvec3 q = uvec3(corner) * uvec3(1597334673u, 3812015801u, 2798796415u);
    uint n = q.x ^ q.y ^ q.z;
    uvec3 h = n * uvec3(1597334673u, 3812015801u, 2798796415u);
    h ^= h >> 15;
    return vec3(h & 65535u) / 32767.5 - 1.0;
}

// Gradient noise, about -0.7..0.7
float noise(vec3 p) {
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    #define CORNER(x, y, z) dot(gradient(i + ivec3(x, y, z)), f - vec3(x, y, z))
    return mix(mix(mix(CORNER(0,0,0), CORNER(1,0,0), u.x), mix(CORNER(0,1,0), CORNER(1,1,0), u.x), u.y),
               mix(mix(CORNER(0,0,1), CORNER(1,0,1), u.x), mix(CORNER(0,1,1), CORNER(1,1,1), u.x), u.y), u.z);
}

// 1 if this texture is fine enough to show details of this size, 0 if they would only be grain
float visible(float frequency) {
    float finest = float(width) * 0.32;
    return 1.0 - smoothstep(finest * 0.4, finest, frequency);
}

// Soft noise in several sizes
float layeredNoise(vec3 p, float frequency, int layers) {
    float sum = 0.0, strength = 1.0;
    for (int i = 0; i < layers; ++i) {
        if (visible(frequency) <= 0.0) break;
        sum += noise(p * frequency + float(i) * 17.3) * strength * visible(frequency);
        frequency *= 2.03;
        strength *= 0.5;
    }
    return sum;
}

// Noise with sharp crests, 0..1. Details are strongest on the crests, valleys stay smooth
float ridgeNoise(vec3 p, float frequency, int layers) {
    float sum = 0.0, strength = 0.55, onCrest = 1.0;
    for (int i = 0; i < layers; ++i) {
        if (visible(frequency) <= 0.0) break;
        float crest = 1.0 - min(abs(noise(p * frequency + float(i) * 11.9)) * 1.9, 1.0);
        crest *= crest * onCrest;
        sum += crest * strength * visible(frequency);
        onCrest = clamp(0.25 + crest * 1.5, 0.0, 1.0);
        frequency *= 2.1;
        strength *= 0.48;
    }
    return sum;
}

void main() {
    vec3 dir = cubemapDirection(face, gl_FragCoord.xy / float(width));
    vec3 p = dir + seed * vec3(3.1, 5.7, 7.3);

    // Bending the space makes coasts and ranges look less like plain noise
    vec3 bend = vec3(layeredNoise(p + 1.7, 2.5, 5), layeredNoise(p + 5.2, 2.5, 5), layeredNoise(p + 9.4, 2.5, 5));

    // Above 0 is land, below 0 is ocean
    float continent = layeredNoise(p + bend * 0.22, 1.5, 9) + landAmount;
    float inland = smoothstep(0.0, 0.30, continent);

    float result = shoreLevel;
    if (continent < 0.0) {
        result += continent * 5.0 - seaDepth * smoothstep(0.03, 0.35, -continent);
    } else {
        result += min(continent, 0.12) * 5.0 + plainsHeight * inland;

        float hills = layeredNoise(p + bend * 0.05, 11.0, 7) + 0.25;
        result += hillHeight * hills * smoothstep(0.02, 0.15, continent);

        float range = smoothstep(-0.05, 0.42, layeredNoise(p + bend * 0.3 + 3.3, 2.2, 6) + mountainAmount)
                    * smoothstep(0.04, 0.25, continent);
        result += peakHeight * range * ridgeNoise(p + bend * 0.06, 6.5, 9);
    }
#ifdef SPLIT_HEIGHT
    // Half floats are too coarse for the height, so the rest goes into a second channel
    result4 = vec4(floor(result), fract(result), 0.0, 1.0);
#else
    result4 = vec4(result, 0.0, 0.0, 1.0);
#endif
}
`;

const SUNLIGHT = `precision highp float;
precision highp int;
const float Re = 300.0;                        // Planet radius
const vec3  PLANET_POS = vec3(0.0, -Re, 0.0);
const float AIR_TOP = 400.0;

const vec3  RAYLEIGH = vec3(0.005408, 0.019083, 0.034444);   // Scattering of red, green and blue at sea level
const vec3  OZONE = vec3(0.0009, 0.0022, 0.0002);            // Without it, the sky near the horizon turns green
const float RAYLEIGH_HEIGHT = 35.0, THIN_HEIGHT = 21.5, OZONE_HEIGHT = 30.0;
const float SUNSET_WARMTH = 0.7;

vec3 airDepth(float h) {
    return RAYLEIGH * exp(-h / RAYLEIGH_HEIGHT - h / THIN_HEIGHT) + OZONE * exp(-h / OZONE_HEIGHT);
}
// Sunlight that reaches a point in the air. x: height, y: angle to the sun. Made once, read by PLANET
uniform vec2 size;
out vec4 result;
void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5) / (size - 1.0);
    float h = uv.x * uv.x * AIR_TOP, mu = uv.y * 2.0 - 1.0;
    float r = Re + h, top = Re + AIR_TOP;
    float way = -r * mu + sqrt(max(r * r * (mu * mu - 1.0) + top * top, 0.0));
    vec3 depth = vec3(0.0);
    const int STEPS = 32;
    for (int i = 0; i < STEPS; ++i) {
        float f0 = float(i) / float(STEPS), f1 = float(i + 1) / float(STEPS);
        float f = 0.5 * (f0 + f1), t = way * f * f;
        depth += airDepth(sqrt(r * r + t * t + 2.0 * r * t * mu) - Re) * way * (f1 * f1 - f0 * f0);
    }
    float low = 1.0 - smoothstep(0.0, 0.35, mu);
    result = vec4(exp(-depth * (1.0 + SUNSET_WARMTH * low)) * mix(1.0, 1.6, low), 1.0);
}
`;

const PLANET = `precision highp float;
precision highp int;
const float Re = 300.0;                        // Planet radius
const vec3  PLANET_POS = vec3(0.0, -Re, 0.0);
const float AIR_TOP = 400.0;

const vec3  RAYLEIGH = vec3(0.005408, 0.019083, 0.034444);   // Scattering of red, green and blue at sea level
const vec3  OZONE = vec3(0.0009, 0.0022, 0.0002);            // Without it, the sky near the horizon turns green
const float RAYLEIGH_HEIGHT = 35.0, THIN_HEIGHT = 21.5, OZONE_HEIGHT = 30.0;
const float SUNSET_WARMTH = 0.7;

vec3 airDepth(float h) {
    return RAYLEIGH * exp(-h / RAYLEIGH_HEIGHT - h / THIN_HEIGHT) + OZONE * exp(-h / OZONE_HEIGHT);
}

in vec2 ndc;
out vec4 FragColor;

uniform vec3 viewPos, lightPos;                // lightPos: the sun
uniform vec3 camRight, camUp, camForward;      // Right and up are scaled to the size of the picture
uniform float time;
uniform highp samplerCube terrain;             // Heights, coarser in each mip level
uniform samplerCube stars;
uniform sampler2D sunlight;

const float MAX_DISTANCE = 3000.0;
const float Rs = 15.0;                         // Sun radius
const float waterAbsorbtion = 0.5, waterHeight = 7.56, mountainHeight = 13.5, snowHeight = 16.5;

// === COLORS ===
const vec3 SNOW     = vec3(0.996, 0.996, 0.996);
const vec3 WATER_ABSORB  = vec3(40.0, 6.0, 2.0);

// Ground
const vec3 GRASS      = vec3(0.150, 0.330, 0.105);
const vec3 GRASS_DRY  = vec3(0.330, 0.390, 0.150);
const vec3 GRASS_HIGH = vec3(0.290, 0.320, 0.190);
const vec3 SAND       = vec3(0.760, 0.640, 0.470);
const vec3 ROCK_DARK  = vec3(0.210, 0.195, 0.185);
const vec3 ROCK_LIGHT = vec3(0.440, 0.405, 0.365);
const vec3 FOREST_FAR = vec3(0.110, 0.240, 0.095);   // Forest seen from space
const int  TERRAIN_SHADOW_STEPS = 18;

// Water
const vec3 WATER_SHALLOW = vec3(0.060, 0.330, 0.360);
const vec3 WATER_DEEP    = vec3(0.012, 0.075, 0.170);
const vec3 SKY_HORIZON   = vec3(0.300, 0.440, 0.560);
const vec3 SKY_ZENITH    = vec3(0.080, 0.200, 0.420);

// Trees
const vec3 FIR_DARK   = vec3(0.095, 0.245, 0.130);
const vec3 FIR_LIGHT  = vec3(0.200, 0.420, 0.190);
const vec3 LEAF_DARK  = vec3(0.170, 0.370, 0.100);
const vec3 LEAF_LIGHT = vec3(0.330, 0.480, 0.140);
const vec3 BARK       = vec3(0.270, 0.235, 0.190);
const vec3 SUN_LIGHT    = vec3(1.45, 1.35, 1.12);
const vec3 SUNSET_LIGHT = vec3(1.55, 0.78, 0.36);   // The sun near the horizon
const vec3 SKY_LIGHT    = vec3(0.42, 0.50, 0.60);
const vec3 GROUND_LIGHT = vec3(0.20, 0.22, 0.15);
const int   SHADOW_STEPS    = 14;
const float SHADOW_DISTANCE = 30.0;   // Trees further away use FAR_SHADOW instead
const float FAR_SHADOW      = 0.6;
const float STAR_FADE        = 0.18;
const float STAR_FADE_HEIGHT = 25.0;

vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return (len < 1e-8) ? vec3(0.0, 1.0, 0.0) : v / len;
}

// === TREES AND PLANET MARCHING ===
const float TREE_ROWS         = 4000.0;  // Rows of tree cells from pole to pole
const float TREE_COLUMN_WIDTH = 1.15;    // Cell width compared to its height
const float TREE_MIN_HEIGHT   = 0.20;
const float TREE_MAX_HEIGHT   = 0.38;
const float TREE_MAX_RADIUS   = 0.10;    // No crown reaches further from its trunk
const float TREE_SAFE_STEP    = 0.17;    // Trees outside the searched cells are further away than this
const float TREE_VIEW_DISTANCE   = 150.0;
const float TREE_DETAIL_DISTANCE = 20.0; // Further away, crowns have no separate branches
const float SHORE_MARGIN      = 0.5;     // Trees keep this height above the water

const int MARCH_STEPS = 260;
const float SLOPE_SAFETY = 0.7;          // Smaller steps, or rays jump through steep mountains

// Terrain height above Re. Uses smaller textures further away
float heightAtLevel(vec3 p, float level) {
    vec2 h = textureLod(terrain, p, max(level - LEVEL_OFFSET, 0.0)).rg;
    return h.r + h.g;
}
float heightNoiseCubemap(vec3 p, float dist) {
    return heightAtLevel(p, log2(max(dist, 25.0) / 25.0));
}

struct TreeHit {
    float dist;     // Signed distance to the nearest tree
    float random;   // 0..1, different for every tree
    float height;   // 0 at the ground, 1 at the top of the tree
    float depth;    // 0 at the trunk, 1 at the tips of the branches
    bool  isWood;
    bool  isConifer;
};

// Four random numbers for a tree cell
vec4 treeHash(vec2 cell) {
    vec4 q = fract(vec4(cell.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
    q += dot(q, q.wzxy + 33.33);
    return fract((q.xxyz + q.yzzw) * q.zywx);
}

// Random number 0..1 for a corner of the noise grid. Whole numbers, so both shaders agree exactly
float cornerRandom(ivec3 corner) {
    uvec3 q = uvec3(corner) * uvec3(1597334673u, 3812015801u, 2798796415u);
    uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
    return float((n ^ (n >> 15)) & 65535u) / 65535.0;
}
float softNoise(vec3 p) {
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec4 near = vec4(cornerRandom(i), cornerRandom(i + ivec3(1,0,0)), cornerRandom(i + ivec3(0,1,0)), cornerRandom(i + ivec3(1,1,0)));
    vec4 far = vec4(cornerRandom(i + ivec3(0,0,1)), cornerRandom(i + ivec3(1,0,1)), cornerRandom(i + ivec3(0,1,1)), cornerRandom(i + ivec3(1,1,1)));
    vec4 x = mix(near, far, f.z);
    return mix(mix(x.x, x.y, f.x), mix(x.z, x.w, f.x), f.y);
}

// Irregular patches in three sizes, about -1..1. Used for clearings.
// Do not use plain sine waves here: they repeat, and from space that looks like rows of dots
float forestPattern(vec3 dir, float scale) {
    vec3 q = dir * scale;
    return (softNoise(q) * 0.5 + softNoise(q.yzx * 2.7 + 31.4) * 0.32 + softNoise(q.zxy * 7.1 + 67.8) * 0.18 - 0.5) * 3.2;
}
// Fast pattern, -1..1, for where each kind of tree grows. It repeats, so use it only where that does not show
float groupPattern(vec3 q) {
    return sin(q.x + 1.7 * sin(q.z * 0.8)) * sin(q.y * 1.1 + 1.3 * sin(q.x * 0.7)) * 0.6
         + sin(q.z * 1.9 + q.y * 1.3) * 0.4;
}
// How many of the trees are missing at a place, 0..1
const float CLEARING_MIN = 0.12;
const float CLEARING_MAX = 0.87;
float clearingAt(vec3 dir) {
    return mix(CLEARING_MIN, CLEARING_MAX, smoothstep(0.35, 1.0, forestPattern(dir, 17.0)));
}

// Fir: a cone made of tiers of hanging branches. side = distance vector from the trunk
float sdConiferCrown(vec2 side, float y, float height, float radius, float random, bool detailed) {
    float r = length(side);
    float bottom = height * 0.13;
    float u = clamp((y - bottom) / (height - bottom), 0.0, 1.0);
    float crown = radius * (1.0 - u);

    if (detailed) {
        float angle = atan(side.y, side.x);
        float tiers = 6.0 + floor(random * 3.0);
        float tierPos = u * tiers + r / radius * 0.55;           // + r: the tips hang down
        float tier = floor(tierPos), inTier = tierPos - tier;
        float sawtooth = mix(1.12, 0.62, inTier) * smoothstep(0.0, 0.12, inTier)
                       + 0.62 * (1.0 - smoothstep(0.0, 0.12, inTier));
        float branches = 0.88 + 0.13 * cos(angle * 7.0 + tier * 2.4 + random * 6.28)
                              + 0.07 * cos(angle * 17.0 - tier * 1.7)
                              + 0.05 * cos(angle * 41.0 + tier * 3.1) * (1.0 - inTier);   // Twigs
        crown *= sawtooth * branches;
    }
    float d = (r - crown) * 0.65;                                // 0.65: the branches are steep
    return max(d, max(bottom - y - r * 0.2, y - height));
}

float smoothMin(float a, float b, float k) {
    float h = max(k - abs(a - b), 0.0) / k;
    return min(a, b) - h * h * k * 0.25;
}

// Broadleaf tree: a few round clumps of leaves that melt together
float sdBroadleafCrown(vec3 q, float height, float radius, float random, bool detailed) {
    float turn = random * 6.28;
    vec3 offset = vec3(cos(turn), 0.0, sin(turn)) * radius * 0.42;
    float d = length(q - vec3(0.0, height * 0.72, 0.0)) - radius * 0.72;
    d = smoothMin(d, length(q - vec3( offset.x, height * 0.58,  offset.z)) - radius * 0.56, radius * 0.25);
    d = smoothMin(d, length(q - vec3(-offset.z, height * 0.54,  offset.x)) - radius * 0.52, radius * 0.25);
    d = smoothMin(d, length(q - vec3(-offset.x, height * 0.60, -offset.z)) - radius * 0.50, radius * 0.25);
    if (detailed) {
        // Bent waves in three sizes, so that no regular pattern shows
        vec3 leaf = q / radius * 6.0 + random * 40.0;
        leaf += 1.3 * sin(leaf.yzx * 0.9);
        d += radius * 0.07 * sin(leaf.x) * sin(leaf.y) * sin(leaf.z);
        leaf = leaf.yzx * 2.1 + 1.1 * sin(leaf.zxy * 1.3);
        d += radius * 0.05 * sin(leaf.x) * sin(leaf.y) * sin(leaf.z);
        leaf = leaf.zxy * 2.2 + sin(leaf.yzx * 1.4);
        d += radius * 0.025 * sin(leaf.x) * sin(leaf.y) * sin(leaf.z);
    }
    return d * 0.7;
}

// Nearest tree to p, found in the 3x3 cells around it
TreeHit nearestTree(vec3 p) {
    TreeHit hit = TreeHit(TREE_SAFE_STEP, 0.0, 0.0, 0.0, false, true);
    vec3 local = p - PLANET_POS;
    float camDist = length(viewPos - p);
    bool detailed = camDist < TREE_DETAIL_DISTANCE;

    float rowAngle = 3.14159265359 / TREE_ROWS;
    float theta = atan(length(local.xz), local.y);
    float phi = atan(local.z, local.x) + 3.14159265359;
    float row = floor(theta / rowAngle);

    for (int dRow = -1; dRow <= 1; ++dRow) {
        float treeRow = row + float(dRow);
        if (treeRow < 0.0 || treeRow >= TREE_ROWS) continue;
        // Rows near the poles are shorter, so they get fewer cells. This keeps the spacing even
        float columns = max(3.0, floor(6.28318530718 * sin((treeRow + 0.5) * rowAngle) / (rowAngle * TREE_COLUMN_WIDTH)));
        float column = floor(phi / 6.28318530718 * columns);

        for (int dColumn = -1; dColumn <= 1; ++dColumn) {
            float treeColumn = mod(column + float(dColumn), columns);
            vec4 random = treeHash(vec2(treeRow, treeColumn));

            float treeTheta = (treeRow + 0.5 + (random.x - 0.5) * 0.6) * rowAngle;
            float treePhi = (treeColumn + 0.5 + (random.y - 0.5) * 0.6) / columns * 6.28318530718 - 3.14159265359;
            float sinPhi = sin(treePhi), cosPhi = cos(treePhi), sinTheta = sin(treeTheta);
            vec3 up = vec3(sinTheta * cosPhi, cos(treeTheta), sinTheta * sinPhi);

            // Cheap test first: skip trees that can not be nearer than the one already found
            float along = dot(local, up);
            vec3 sideways = local - up * along;
            if ((length(sideways) - TREE_MAX_RADIUS) * 0.65 > hit.dist) continue;

            if (random.z < CLEARING_MIN) continue;      // Never a tree here, see clearingAt()
            float ground = heightNoiseCubemap(up, camDist);
            if (ground < waterHeight + SHORE_MARGIN) continue;
            // Fewer and fewer trees up to the tree line
            if (ground > mountainHeight - 3.5 * random.y * random.y) continue;

            vec3 east = vec3(-sinPhi, 0.0, cosPhi);
            vec3 north = cross(up, east);
            float height = mix(TREE_MIN_HEIGHT, TREE_MAX_HEIGHT, random.w * random.w * 0.6 + random.x * 0.4);
            vec3 q = vec3(dot(sideways, east), along - Re - ground, dot(sideways, north));

            // Broadleaf trees grow low and in groups, firs everywhere else
            float lowland = 1.0 - smoothstep(1.0, 5.0, ground - waterHeight);
            bool isConifer = random.y > 0.08;
            if (isConifer && random.y < 0.08 + 0.8 * lowland)       // Only look at the pattern if it matters
                isConifer = random.y > 0.08 + 0.8 * lowland * smoothstep(-0.3, 0.4, groupPattern(up.zxy * 60.0));

            float radius, crown;
            if (isConifer) {
                radius = height * mix(0.21, 0.27, random.z);
                crown = sdConiferCrown(q.xz, q.y, height, radius, random.x, detailed);
            } else {
                height *= 0.8;
                radius = min(height * 0.36, TREE_MAX_RADIUS * 0.95);
                crown = sdBroadleafCrown(q, height, radius, random.x, detailed);
            }
            float r = length(q.xz);
            float trunkRadius = height * 0.028 * (1.0 + 0.8 * exp(-max(q.y, 0.0) / height * 25.0));
            float trunk = max((r - trunkRadius) * 0.8, max(q.y - height * 0.6, -q.y - 0.06));

            float d = min(crown, trunk);
            // The pattern is slow, so ask for clearings last and only for the nearest tree
            if (d < hit.dist && (random.z > CLEARING_MAX || random.z >= clearingAt(up))) {
                hit = TreeHit(d, random.w, clamp(q.y / height, 0.0, 1.0),
                              clamp(r / radius, 0.0, 1.0), trunk < crown, isConifer);
            }
        }
    }
    return hit;
}

// Distance to the surface of the water, or MAX_DISTANCE if the ray misses it
float waterDistance(vec3 rayOrigin, vec3 rayDirection) {
    vec3 local = rayOrigin - PLANET_POS;
    float along = dot(local, rayDirection);
    float inside = along * along - dot(local, local) + (Re + waterHeight) * (Re + waterHeight);
    float t = inside > 0.0 ? -along - sqrt(inside) : -1.0;
    return t > 0.0 ? t : MAX_DISTANCE;
}

// Marches to the terrain or a tree. Returns the distance, or MAX_DISTANCE if nothing was hit
float marchPlanet(vec3 rayOrigin, vec3 rayDirection, out bool hitTree) {
    float t = 0.0, prevT = 0.0, prevD = 0.0;
    bool hasPrev = false;
    hitTree = false;
    for (int i = 0; i < MARCH_STEPS; ++i) {
        vec3 p = rayOrigin + rayDirection * t;
        vec3 local = p - PLANET_POS;
        float radius = length(local);
        if (radius > Re + 34.0 && dot(local, rayDirection) >= 0.0) return MAX_DISTANCE;  // Leaves the planet

        if (radius > Re + 35.0) {                // Above all mountains: go straight down to them
            float along = dot(local, rayDirection);
            float inside = along * along - radius * radius + (Re + 34.0) * (Re + 34.0);
            if (inside < 0.0) return MAX_DISTANCE;
            t += -along - sqrt(inside);
            continue;
        }
        float terrain = radius - Re - heightNoiseCubemap(local, t);
        float d = terrain * SLOPE_SAFETY;
        bool nearTree = false;
        if (t < TREE_VIEW_DISTANCE) {
            if (terrain > 0.6) {
                d = max((terrain - 0.5) * SLOPE_SAFETY, 0.06);   // Above all trees, no need to look for them
            } else {
                // Far away, bigger steps are fine because trees are only a few pixels tall
                float tree = nearestTree(p).dist;
                if (tree >= TREE_SAFE_STEP) tree += t * 0.004;
                if (tree < d) { d = tree; nearTree = true; }
            }
        }

        float threshold = clamp(0.0007 * t, 0.0001, 0.03);
        // Rays that slide along the ground can run out of steps. They count as a hit as well
        if (d < threshold || (i == MARCH_STEPS - 1 && d < 0.01 * t)) {
            hitTree = nearTree;
            return (hasPrev && d < 0.0) ? mix(prevT, t, prevD / (prevD - d)) : t;
        }
        hasPrev = true; prevT = t; prevD = d;
        t += max(d, 0.0008 * t);               // Rays along the horizon would need too many tiny steps
        if (t > MAX_DISTANCE) return MAX_DISTANCE;
    }
    return MAX_DISTANCE;
}

// === TREE NORMALS, SHADOWS AND LIGHTING ===
vec3 treeNormal(vec3 p, float dist) {
    float eps = max(0.0015, 0.0008 * dist);
    vec2 k = vec2(1.0, -1.0);
    return safeNormalize(k.xyy * nearestTree(p + k.xyy * eps).dist + k.yyx * nearestTree(p + k.yyx * eps).dist
                       + k.yxy * nearestTree(p + k.yxy * eps).dist + k.xxx * nearestTree(p + k.xxx * eps).dist);
}
// Wide steps, so that the triangles of the height texture do not show
vec3 terrainNormal(vec3 p, float dist) {
    vec3 up = safeNormalize(p - PLANET_POS);
    vec3 a = safeNormalize(cross(up, abs(up.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0)));
    vec3 b = cross(up, a);
    float eps = max(0.08, 0.002 * dist);
    float slopeA = heightNoiseCubemap(p - PLANET_POS + a * eps, dist) - heightNoiseCubemap(p - PLANET_POS - a * eps, dist);
    float slopeB = heightNoiseCubemap(p - PLANET_POS + b * eps, dist) - heightNoiseCubemap(p - PLANET_POS - b * eps, dist);
    return safeNormalize(up * 2.0 * eps - a * slopeA - b * slopeB);
}

// 1 in full sun, 0 in shadow. Edges get softer further away from the tree
float treeShadow(vec3 p, vec3 lightDir, float dist) {
    if (dist > SHADOW_DISTANCE) return FAR_SHADOW;
    float light = 1.0, t = 0.02;
    for (int i = 0; i < SHADOW_STEPS; ++i) {
        float d = nearestTree(p + lightDir * t).dist;
        light = min(light, 10.0 * d / t + 0.15 * (1.0 - smoothstep(0.02, 0.08, t)));
        if (light < 0.02) break;
        t += clamp(d, 0.012, 0.15);
        if (t > 1.6) break;
    }
    light = smoothstep(0.0, 1.0, clamp(light, 0.0, 1.0));
    return mix(light, FAR_SHADOW, smoothstep(SHADOW_DISTANCE * 0.5, SHADOW_DISTANCE, dist));
}

// Light from the sun, the sky and the ground. Shadows only block the sun, so they never turn black
vec3 forestLight(vec3 baseColor, vec3 normal, vec3 up, vec3 lightDir, float shadow, float occlusion, float softness) {
    float day = smoothstep(-0.12, 0.15, dot(up, lightDir));
    float diffuse = max((dot(normal, lightDir) + softness) / (1.0 + softness), 0.0);
    vec3 sky = mix(GROUND_LIGHT, SKY_LIGHT, dot(normal, up) * 0.5 + 0.5) * mix(0.25, 1.0, day);
    vec3 sun = mix(SUNSET_LIGHT, SUN_LIGHT, smoothstep(0.0, 0.35, dot(up, lightDir)));
    return baseColor * (sun * diffuse * shadow * day + sky * occlusion);
}

// Shadow of mountains and hills. 1 in full sun, 0 in shadow
float terrainShadow(vec3 p, vec3 lightDir, float dist) {
    float light = 1.0, t = 0.15 + dist * 0.004;
    for (int i = 0; i < TERRAIN_SHADOW_STEPS; ++i) {
        vec3 local = p + lightDir * t - PLANET_POS;
        float radius = length(local);
        if (radius > Re + 32.0) break;                // Above all mountains
        float above = radius - Re - heightNoiseCubemap(local, dist + t);
        light = min(light, 0.5 + 9.0 * above / t);
        if (light < 0.01) return 0.0;
        t += clamp(above * 0.8, 0.12 + t * 0.14, 6.0);
    }
    return smoothstep(0.0, 1.0, light);
}

vec3 shadeTree(vec3 p, vec3 viewDir, float dist) {
    TreeHit tree = nearestTree(p);
    vec3 up = safeNormalize(p - PLANET_POS);
    vec3 lightDir = safeNormalize(lightPos - p);
    vec3 normal = treeNormal(p, dist);
    // Far trees are smaller than a pixel. A calmer normal keeps them from flickering
    normal = safeNormalize(mix(normal, up, 0.6 * smoothstep(20.0, 120.0, dist)));

    vec3 color;
    float occlusion, softness;
    if (tree.isWood) {
        color = BARK * mix(0.75, 1.2, tree.random);
        occlusion = 0.55; softness = 0.0;
    } else {
        color = tree.isConifer ? mix(FIR_DARK, FIR_LIGHT, tree.random) : mix(LEAF_DARK, LEAF_LIGHT, tree.random);
        // Tips are young and light, the inside of the crown is dark
        float outside = tree.isConifer ? clamp(tree.depth / max(1.05 - tree.height, 0.05), 0.0, 1.0) : tree.height;
        color *= mix(0.6, 1.3, outside * outside);
        float detail = 1.0 - smoothstep(3.0, 9.0, dist);
        color *= 1.0 + detail * 0.45 * (softNoise((p - PLANET_POS) * 150.0) - 0.5);   // Needles and leaves
        occlusion = mix(0.4, 1.0, tree.height) * mix(0.6, 1.0, outside);
        softness = 0.35;
        // Leaves glow a little when the sun is behind them
        color += color * vec3(0.5, 0.6, 0.1) * pow(max(dot(-viewDir, lightDir), 0.0), 4.0) * outside;
    }
    float shadow = terrainShadow(p + up * 0.05, lightDir, dist);
    if (shadow > 0.01) shadow *= treeShadow(p + normal * 0.012, lightDir, dist);
    return forestLight(color, normal, up, lightDir, shadow, occlusion, softness);
}

// === GROUND ===
// Soft noise around 0 for details on the ground
float groundNoise(vec3 local, float scale) {
    return softNoise(local * scale) - 0.5;
}

// Small bumps, so that the ground does not look like plastic up close
vec3 addBumps(vec3 normal, vec3 local, float strength, float dist) {
    strength *= 1.0 - smoothstep(8.0, 35.0, dist);
    if (strength < 0.01) return normal;
    vec2 e = vec2(0.02, 0.0);
    #define BUMPS(q) (groundNoise(q, 9.0) + 0.5 * groundNoise(q, 23.0) + 0.25 * groundNoise(q, 60.0))
    float here = BUMPS(local);
    vec3 slope = vec3(BUMPS(local + e.xyy), BUMPS(local + e.yxy), BUMPS(local + e.yyx)) - here;
    slope -= normal * dot(slope, normal);
    return safeNormalize(normal - slope * strength);
}

// Color of the ground: sand, grass, rock and snow, chosen by height and steepness.
// bumpiness: how rough the surface is
vec3 groundColor(vec3 local, vec3 up, vec3 normal, float height, out float bumpiness) {
    float aboveSea = height - waterHeight;
    float flatness = dot(normal, up);
    float large = groundNoise(local, 0.12) + 0.5 * groundNoise(local, 0.35);
    float medium = groundNoise(local, 1.3) + 0.5 * groundNoise(local, 3.1);
    float fine = groundNoise(local, 14.0) + 0.5 * groundNoise(local, 37.0);

    vec3 grassColor = mix(GRASS, GRASS_DRY, smoothstep(-0.25, 0.45, large + medium * 0.4));
    grassColor = mix(grassColor, GRASS_HIGH, smoothstep(waterHeight + 2.0, mountainHeight, height));
    grassColor *= 1.0 + 0.5 * fine;

    // Layers of stone, slightly bent
    float layers = groundNoise(vec3(height * 3.0 + large * 2.5 + medium * 0.6, large * 2.0, 0.0), 1.0);
    vec3 rockColor = mix(ROCK_DARK, ROCK_LIGHT, clamp(0.5 + layers * 0.7 + medium * 0.7 + large * 0.4, 0.0, 1.0));
    rockColor *= 1.0 + 0.5 * fine;

    vec3 sandColor = SAND * (1.0 + 0.18 * fine);
    sandColor *= mix(0.55, 1.0, smoothstep(0.0, 0.07, aboveSea + medium * 0.03));    // Wet at the water

    float beach = 1.0 - smoothstep(0.12, 0.26, aboveSea + medium * 0.12);
    float steep = 1.0 - smoothstep(0.76, 0.88, flatness + medium * 0.08);
    float bare = smoothstep(mountainHeight - 1.0, mountainHeight + 1.5, height + medium * 1.5 + large);
    float rock = max(steep, bare) * (1.0 - beach * 0.6);
    float snow = smoothstep(snowHeight - 0.8, snowHeight + 0.8, height + medium * 1.6 + large * 2.0)
               * smoothstep(0.55, 0.72, flatness + medium * 0.1);

    vec3 color = mix(grassColor, sandColor, beach);
    color = mix(color, rockColor, rock);
    color = mix(color, SNOW * 0.92, snow);
    bumpiness = mix(mix(mix(0.35, 0.10, beach), 1.0, rock), 0.12, snow);
    return color;
}

vec3 shadeGround(vec3 p, float dist) {
    vec3 local = p - PLANET_POS;
    vec3 up = safeNormalize(local);
    vec3 lightDir = safeNormalize(lightPos - p);
    float height = length(local) - Re;
    vec3 normal = terrainNormal(p, dist);

    float bumpiness;
    vec3 color = groundColor(local, up, normal, height, bumpiness);
    normal = addBumps(normal, local, bumpiness, dist);

    float shadow = terrainShadow(p + up * 0.02, lightDir, dist);
    float occlusion = 1.0;
    // Between the trees the ground is darker and gets their shadows
    float forest = smoothstep(SHORE_MARGIN, SHORE_MARGIN + 0.3, height - waterHeight)
                 * (1.0 - smoothstep(mountainHeight - 1.0, mountainHeight + 0.5, height));
    if (forest > 0.0 && dist < TREE_VIEW_DISTANCE) {
        if (shadow > 0.01) shadow *= mix(1.0, treeShadow(p + up * 0.004, lightDir, dist), forest);
        occlusion = mix(1.0, 0.45 + 0.55 * smoothstep(0.0, 0.12, nearestTree(p).dist), forest);
    }
    // No trees are drawn far away, so the ground slowly takes their color
    float far = smoothstep(TREE_VIEW_DISTANCE * 0.6, TREE_VIEW_DISTANCE, dist);
    if (forest * far > 0.0) {
        float trees = forest * (1.0 - clearingAt(up)) * (1.0 - smoothstep(0.4, 0.8, bumpiness));
        color = mix(color, FOREST_FAR, 0.75 * trees * far);
    }
    return forestLight(color, normal, up, lightDir, shadow, occlusion, 0.0);
}

// === WATER ===
// Normal of the moving water. Waves run in many directions and fade out in the distance
vec3 waterNormal(vec3 local, vec3 up, float dist) {
    vec3 slope = vec3(0.0);
    float frequency = 1.6, strength = 0.055, turn = 0.0;
    vec3 q = local + 0.5 * vec3(groundNoise(local, 0.5), groundNoise(local.yzx, 0.5), groundNoise(local.zxy, 0.5));
    for (int i = 0; i < 7; ++i) {
        turn += 2.4;
        vec3 direction = normalize(vec3(cos(turn), sin(turn * 1.7), sin(turn)));
        float visible = 1.0 - smoothstep(0.15, 0.6, frequency * dist * 0.0018);   // Smaller than a pixel: skip
        slope += direction * cos(dot(q, direction) * frequency + time * sqrt(frequency) * 0.7) * strength * visible;
        frequency *= 1.55;
        strength *= 0.88;
    }
    slope -= up * dot(slope, up);
    return safeNormalize(up + slope);
}

// Water in front of the seabed or land. behind: color of what is under the water, thickness: way through it
vec3 shadeWater(vec3 p, vec3 rayDirection, float dist, vec3 behind, float thickness) {
    vec3 local = p - PLANET_POS;
    vec3 up = safeNormalize(local);
    vec3 lightDir = safeNormalize(lightPos - p);
    vec3 normal = waterNormal(local, up, dist);
    float day = smoothstep(-0.12, 0.15, dot(up, lightDir));
    float sunHeight = max(dot(up, lightDir), 0.0);
    float depth = max(waterHeight - heightNoiseCubemap(local, dist), 0.0);   // Straight down

    // Light is swallowed on its way through the water, red first
    vec3 transmittance = exp(-WATER_ABSORB * 0.06 * thickness / waterAbsorbtion);
    vec3 body = mix(WATER_SHALLOW, WATER_DEEP, smoothstep(0.1, 2.5, depth)) * day * (0.35 + 0.65 * sunHeight);
    vec3 color = mix(body, behind, transmittance);

    // Reflection of the sky, strongest when looking along the surface
    float facing = max(-dot(rayDirection, normal), 0.0);
    float mirror = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
    vec3 reflected = reflect(rayDirection, normal);
    vec3 sky = mix(SKY_HORIZON, SKY_ZENITH, clamp(dot(reflected, up) * 1.6, 0.0, 1.0)) * mix(0.04, 1.0, day);
    color = mix(color, sky, mirror * 0.8);

    // Glitter of the sun. Far waves are not visible one by one, so the glitter becomes a wide glow
    float shine = mix(500.0, 60.0, smoothstep(5.0, 250.0, dist));
    float glitter = pow(max(dot(reflected, lightDir), 0.0), shine) * mix(2.5, 0.45, smoothstep(5.0, 250.0, dist));
    color += mix(SUNSET_LIGHT, SUN_LIGHT, smoothstep(0.0, 0.35, sunHeight)) * glitter * day;

    // Foam: an edge at the beach and lines that roll towards it
    float pattern = groundNoise(local + up * time * 0.05, 7.0) + 0.6 * groundNoise(local, 19.0);
    float edge = 1.0 - smoothstep(0.01, 0.05, depth + pattern * 0.04);
    float rolling = smoothstep(0.75, 1.0, sin(depth * 32.0 + time * 0.9 + pattern * 3.0))
                  * (1.0 - smoothstep(0.05, 0.28, depth)) * smoothstep(-0.15, 0.35, pattern);
    float foam = max(edge, rolling * 0.7) * (1.0 - smoothstep(12.0, 50.0, dist));
    vec3 foamColor = vec3(0.85) * (SUN_LIGHT * sunHeight * day + SKY_LIGHT * mix(0.25, 1.0, day));
    return mix(color, foamColor, foam * 0.8);
}

// Darker, greyer and a bit colder, most of all when the sun is low.
const float mood = 1.0;
vec3 moody(vec3 color, float sunHeight) {
    float amount = mood * mix(0.45, 1.0, 1.0 - smoothstep(0.25, 0.8, sunHeight));
    float grey = dot(color, vec3(0.3, 0.6, 0.1));
    color = mix(color, grey * vec3(0.88, 1.0, 1.14), 0.35 * amount);
    return color * mix(1.0, 0.62, amount);
}

// Stars fade behind a bright sky. 0: all stars visible, 1: none
float starFade(vec3 rayOrigin, vec3 rayDirection) {
    float air = 0.0, t = 4.0, stepLength = 8.0;
    for (int i = 0; i < 8; ++i) {
        vec3 local = rayOrigin + rayDirection * t - PLANET_POS;
        float radius = length(local);
        float sunHeight = dot(local / radius, safeNormalize(lightPos - PLANET_POS));
        air += exp(-max(radius - Re, 0.0) / STAR_FADE_HEIGHT) * smoothstep(-0.12, 0.25, sunHeight) * stepLength;
        t += stepLength;
        stepLength *= 1.8;
    }
    return 1.0 - exp(-air * STAR_FADE);
}

// === ATMOSPHERE ===
const int   SKY_STEPS = 12;
const float SUN_INTENSITY = 3.0;
const float MIE = 0.0009, MIE_HEIGHT = 17.2, MIE_G = 0.76;

// Sunrays: mountains keep the sun out of the haze behind them
const int   SUNRAY_STEPS = 20;
const int   SUNRAY_SHADOW_STEPS = 8;
const float SUNRAY_TOP = 30.0;           // Above this height, no mountain blocks the sun
const float SUNRAY_RANGE = 170.0;
const float SUNRAY_MAX_DISTANCE = 500.0;
const float MIST_DENSITY = 0.012;
const float MIST_HEIGHT = 9.0;
const float RAY_CONTRAST = 2.2;          // Higher: clearer and darker gaps between the rays
const vec3  RAY_COLOR = vec3(1.18, 1.0, 0.70);

vec3 sunlightAt(vec3 local, vec3 lightDir) {
    float r = length(local);
    vec2 uv = vec2(sqrt(clamp((r - Re) / AIR_TOP, 0.0, 1.0)), dot(local / r, lightDir) * 0.5 + 0.5);
    vec2 size = vec2(textureSize(sunlight, 0));
    return textureLod(sunlight, (uv * (size - 1.0) + 0.5) / size, 0.0).rgb;
}
float rayleighPhase(float u) { return 0.0596831 * (1.0 + u * u); }
float miePhase(float u) {
    float g2 = MIE_G * MIE_G;
    return 0.1193662 * (1.0 - g2) * (1.0 + u * u) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * MIE_G * u, 1.5));
}
float mieScatter(float h, float sunHeight) {
    float fog = 1.0 + 12.0 * exp(-h / 2.5) * (1.0 - smoothstep(0.0, 0.3, sunHeight));
    return MIE * exp(-h / MIE_HEIGHT) * fog;
}

// Light of the air between the camera and end
vec3 airLight(vec3 viewDir, float end, vec3 lightDir, float mu) {
    vec3 sum = vec3(0.0), depth = vec3(0.0), lastAir = vec3(0.0);
    float lastT = 0.0, phaseR = rayleighPhase(mu), phaseM = miePhase(mu);
    for (int i = 0; i < SKY_STEPS; ++i) {
        float f = (float(i) + 0.5) / float(SKY_STEPS), t = end * f * f;
        vec3 local = viewPos + viewDir * t - PLANET_POS;
        float radius = length(local), h = radius - Re;
        vec3 air = airDepth(h);
        depth += (i == 0 ? air : 0.5 * (air + lastAir)) * (t - lastT);
        lastAir = air; lastT = t;
        vec3 scatter = RAYLEIGH * exp(-h / RAYLEIGH_HEIGHT) * phaseR + mieScatter(h, dot(local / radius, lightDir)) * phaseM;
        sum += exp(-depth) * sunlightAt(local, lightDir) * scatter;
    }
    return sum * end / float(SKY_STEPS) * SUN_INTENSITY;
}

// How much sun reaches a point in the air. 1: full sun, 0: behind a mountain
float sunVisible(vec3 p, vec3 lightDir) {
    float light = 1.0, t = 0.3;
    for (int i = 0; i < SUNRAY_SHADOW_STEPS; ++i) {
        vec3 local = p + lightDir * t - PLANET_POS;
        float radius = length(local);
        if (radius > Re + SUNRAY_TOP) break;
        float above = radius - Re - heightAtLevel(local, 2.0);
        light = min(light, 0.5 + 14.0 * above / t);      // Close misses give soft edges
        if (light < 0.01) return 0.0;
        t += clamp(above * 0.9, 0.5 + t * 0.25, 12.0);
    }
    return smoothstep(0.0, 1.0, light);
}

// Different start for each pixel, so that few steps do not show as stripes
float pixelNoise() {
    return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
}

// Sunlight that mountains take out of the air (missing) and mist in the valleys (x: in the sun, y: all)
void sunrays(vec3 viewDir, float hitDistance, vec3 lightDir, float mu, out vec3 missing, out vec2 mist) {
    missing = vec3(0.0);
    mist = vec2(0.0);
    vec3 local = viewPos - PLANET_POS;
    float along = dot(local, viewDir);
    float inside = along * along - dot(local, local) + (Re + SUNRAY_TOP) * (Re + SUNRAY_TOP);
    if (inside <= 0.0) return;
    float start = max(-along - sqrt(inside), 0.0);
    float end = min(min(-along + sqrt(inside), hitDistance), start + SUNRAY_RANGE);
    if (end <= start || start > SUNRAY_MAX_DISTANCE) return;

    float phaseR = rayleighPhase(mu), phaseM = miePhase(mu);
    float offset = pixelNoise(), seen = 1.0;
    for (int i = 0; i < SUNRAY_STEPS; ++i) {
        float f = (float(i) + offset) / float(SUNRAY_STEPS);     // Smaller steps near the camera
        float t = start + (end - start) * f * (0.3 + 0.7 * f);
        float ds = (end - start) * (0.3 + 1.4 * f) / float(SUNRAY_STEPS);
        vec3 X = viewPos + viewDir * t;
        float radius = length(X - PLANET_POS), h = radius - Re;
        float visible = sunVisible(X, lightDir);
        float thin = 1.0 - smoothstep(0.35, 1.0, h / SUNRAY_TOP);
        vec3 air = RAYLEIGH * exp(-h / RAYLEIGH_HEIGHT) * phaseR
                 + mieScatter(h, dot((X - PLANET_POS) / radius, lightDir)) * phaseM;
        missing += air * (1.0 - visible) * thin * ds;
        float density = MIST_DENSITY * exp(-max(h - waterHeight, 0.0) / MIST_HEIGHT) * thin;
        mist += vec2(visible, 1.0) * density * seen * ds;
        seen *= exp(-density * ds);
    }
    float fade = 1.0 - smoothstep(0.5, 1.0, start / SUNRAY_MAX_DISTANCE);
    missing *= sunlightAt(local + viewDir * mix(start, end, 0.3), lightDir) * SUN_INTENSITY * fade;
    mist *= fade;
}

// === MAIN ===
void main() {
    vec3 rayDirection = normalize(camForward + camRight * ndc.x + camUp * ndc.y);
    vec3 local = viewPos - PLANET_POS;
    vec3 lightDir = normalize(lightPos - viewPos);
    float sunHeight = dot(normalize(local), lightDir), mu = dot(rayDirection, lightDir);

    // The planet is marched only once. The desktop version does it again for the air
    bool hitTree;
    float ground = marchPlanet(viewPos, rayDirection, hitTree);
    float water = waterDistance(viewPos, rayDirection);
    float hit = min(ground, water);
    vec3 color = vec3(0.0);
    if (ground < MAX_DISTANCE) {
        vec3 p = viewPos + rayDirection * ground;
        color = hitTree ? shadeTree(p, -rayDirection, ground) : shadeGround(p, ground);
    }
    if (water < ground) color = shadeWater(viewPos + rayDirection * water, rayDirection, water, color, ground - water);

    if (hit < MAX_DISTANCE) {
        color = moody(color, sunHeight);
    } else {
        color = textureLod(stars, rayDirection, 0.0).rgb * (1.0 - starFade(viewPos, rayDirection));
        vec3 toSun = lightPos - viewPos;
        float d2 = dot(toSun, toSun) * (1.0 - mu * mu);
        if (mu > 0.0 && d2 < Rs * Rs) color = vec3(1.0 - smoothstep(Rs * Rs * 0.25, Rs * Rs, d2));
    }

    // Way through the air
    float along = dot(local, rayDirection);
    float inside = along * along - dot(local, local) + (Re + AIR_TOP) * (Re + AIR_TOP);
    float leave = inside > 0.0 ? max(-along + sqrt(inside), 0.0) : 0.0;
    float end = min(hit, leave);
    vec3 sky = airLight(rayDirection, end, lightDir, mu);

    vec3 missing;
    vec2 mist;
    sunrays(rayDirection, end, lightDir, mu, missing, mist);
    // Shadowed air still gets some light from the rest of the sky, so it never turns black
    sky = moody(max(sky - missing, sky * 0.15), sunHeight);

    // Mist glows towards the sun
    float glow = 0.6 * 0.0596831 / pow(1.25 - mu, 1.5) + 0.04;
    float rays = mist.y * pow(clamp(mist.x / max(mist.y, 0.00001), 0.0, 1.0), RAY_CONTRAST) * 1.8;
    vec3 shine = RAY_COLOR * sunlightAt(local, lightDir) * SUN_INTENSITY * glow * rays;
    float brightest = max(max(shine.r, shine.g), max(shine.b, 0.0001));
    color += sky + shine * (1.0 - exp(-brightest)) / brightest;

    // A little grain hides the steps between dark colors
    color += (pixelNoise() - 0.5) / 255.0;
    FragColor = vec4(color, 1.0);
}
`;
