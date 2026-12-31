package clock

import "time"

// Now 是进程级时钟单例；测试可直接替换。
var Now = time.Now
