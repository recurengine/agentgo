cmake_minimum_required(VERSION 3.22.1)
project(relayzstd C CXX)

add_library(relayzstd SHARED relay_zstd.cpp ../../../../native/zstd.c)
target_include_directories(relayzstd PRIVATE ../../../../native)
target_compile_options(relayzstd PRIVATE -O3 -DNDEBUG)
