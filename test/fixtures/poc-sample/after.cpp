#include <cmath>
#include <span>

struct OnePole {
    float coeff = 0.0f;
    float z = 0.0f;

    void setCutoff(float hz, float sampleRate) {
        coeff = std::exp(-2.0f * M_PI * hz / sampleRate);
    }

    void reset() { z = 0.0f; }

    float process(float x) {
        z = x * (1.0f - coeff) + z * coeff;
        return z;
    }
};

void render(std::span<float> buf, OnePole& f) {
    for (float& s : buf) {
        s = f.process(s);
    }
}
