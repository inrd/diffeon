#include <vector>
#include <cmath>

struct OnePole {
    float a = 0.0f;
    float z = 0.0f;

    float process(float x) {
        z = x * (1.0f - a) + z * a;
        return z;
    }

    void setCutoff(float hz, float sr) {
        a = std::exp(-2.0f * M_PI * hz / sr);
    }
};

void render(std::vector<float>& buf, OnePole& f) {
    for (size_t i = 0; i < buf.size(); ++i) {
        buf[i] = f.process(buf[i]);
    }
}
