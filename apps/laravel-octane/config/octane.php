<?php

// Keys left out keep the defaults of the Octane package.
return [
    'server' => 'swoole',

    // Never restart a worker. The option --max-requests=0 would fall back to the default of 500.
    'max_requests' => 0,

    'swoole' => [
        // The default resets OPcache when a worker starts, which kept most files out of OPcache and the JIT here.
        'clear_opcache' => false,
        'options' => [
            // Octane defaults to one reactor thread per worker; every Swoole target uses one per CPU.
            'reactor_num' => (int) env('SERVER_REACTORS', 1),
        ],
    ],
];
